# `RootfsInstaller.ensure()` 单飞与替换契约

- **文档类型**：契约（不变量 / 边界 / 反证 / 未验证）
- **基底**：`87db84e`（批次四，F-1 事务化 / F-2 baseId / 复审整改）
- **代码**：`android/android/app/src/main/java/com/agentlray/app/RootfsInstaller.kt`
- **调用方**：`App.onCreate` 的后台线程、`App.ensureLayout()`（`MainActivity.onStart → runtime.start()` 路径）
- **相关设计**：`docs/design/design-android-mobile-app.zh-CN.md` §3/§4.4/§6.1

## 1. 不变量

1. **单飞（single-flight）**：同一进程内，`ensure()` 任意并发调用都串行执行；第二个调用者等待第一个完成后
   返回同一份布局。实现：`@Synchronized fun ensure()`。
2. **就绪判定 = 版本标记 + 完整性哨兵**：`isReady()` 同时要求目标目录非空、版本标记内容等于期望版本、
   关键路径存在（rootfs → `usr/local/bin/node`；app → `bin/thin-server.js`）。三者缺一即重建，缓存命中
   不能绕过哨兵。
3. **临时目录 + 原子替换**：解压先写入 `<target>.tmp`，校验哨兵后替换目标；失败时删除 tmp，不留下
   半包。rootfs 层保持「删旧目标 → rename（失败回退拷贝）」。
4. **版本标记只在替换成功后写入**：解压/替换失败时旧标记保持原值，下次启动仍判未就绪并重试。
5. **app 层事务化（F-1）**：`runtime/app-upgrade.json` 记录 `prepare|upgrade`；`ensure()` 入口先
   `recoverAppUpgrade()`。`phase=upgrade` 且 tmp 完整 → 继续替换；tmp 不在但 app 完整 → 只补标记与
   收尾（日志 `app upgrade recovered`）；否则丢弃事务重解。新 APK 版本接手旧事务时丢弃旧事务。
6. **rootfs 版本只认 baseId（F-2）**：`baseId` 由构建输入（ABI/suite/mirror/packages、dpkg 全量
   name/version、apt 缓存 deb 的 SHA-256、Node 版本与 SHA-256）推导，不含 app 版本号；APK 升级但
   输入不变时 rootfs 原样保留。清单缺 `baseId` 时退回 `version`，两者皆缺才退回 APK 版本标记（保守重建）。
7. **数据目录永不参与替换**：`filesDir/.agentlray` 是持久数据（hosts/secret/dsh 凭据），任何层重建
   都不触碰。

## 2. 边界（不覆盖什么）

- **跨进程**：不覆盖两个 app 进程同时操作同一 `filesDir` 的场景。Android 正常生命周期下同一包名只有
  一个应用进程；多进程 `android:process` 配置不在本契约内。
- **跨挂载 rename**：`renameTo` 跨文件系统会失败；回退为 `copyRecursively`，此时不是原子操作，进程被
  杀可能留下部分目标目录——由下次启动的哨兵判定重建兜底，不保证「零重解」。
- **磁盘满 / 权限异常**：解压或写标记失败时抛 `IllegalStateException`，由 `App` 记录日志并展示失败态；
  本契约不承诺自动清理磁盘或提权。
- **journal 自身损坏**：`app-upgrade.json` 无法解析时按「无事务」处理（清 tmp、正常重解），不抛错。
- **rootfs 内用户数据**：rootfs 重建仍会整体替换（F-2 只保证输入不变时不重建）；用户装进 rootfs 的
  包在 baseId 变化后不保留。
- **并发写 settings/凭据**：不属于本契约，见 `lib/settings.js` / `lib/secret.js` 的原子写实现。

## 3. 反证清单（怎么证明它坏了）

| # | 破坏方式 | 期望观察到的失败 |
| --- | --- | --- |
| 1 | 去掉 `@Synchronized`，让 `App.onCreate` 与 `MainActivity.onStart` 并发调用 | 两条路径共用 `runtime/rootfs.tmp`，互相删除/重建；可能出现「ensure 正常返回但 rootfs 缺 `usr/local/bin/node`」 |
| 2 | `isReady()` 去掉哨兵检查，只比版本标记 | 陈旧/半成品目录被当作就绪，启动时报 node 不存在或薄服务入口缺失 |
| 3 | 解压后不校验 tmp 内哨兵直接 rename | 磁盘/流异常导致的残缺包被静默接受 |
| 4 | 在删除旧目标与 rename 之间杀进程（rootfs 层） | 旧目标已删、新目标未就位；下次启动哨兵判未就绪 → 全量重解（可接受，但会重解） |
| 5 | 在 `phase=upgrade` 落盘后、rename 前杀进程（app 层） | 下次启动 `recoverAppUpgrade()` 应从 tmp 续做，**不重解** app-bundle |
| 6 | 在 rename 完成、写标记前杀进程（app 层） | 下次启动 tmp 已不在、app 完整 → 只补标记，日志 `app upgrade recovered` |
| 7 | 只改 `APP_VERSION_NAME`（如 0.1.1 → 0.1.2）重建 APK | rootfs 目录 mtime 不变、`.rootfs.version` 内容不变（baseId 相同） |
| 8 | 改 Node 版本、deb 版本/哈希（或 `--update-lock`）后重建 APK | baseId 变化 → rootfs 整体重解 |

## 4. 未验证

- **无真机/模拟器实测**：本机已用 JDK 21 + Android SDK 35 通过 `:app:compileDebugKotlin`，但未安装 APK
  验证真实杀进程/断电时序。
- **进程被系统直接 kill（SIGKILL）后的 journal 恢复**：逻辑上由 `recoverAppUpgrade()` 覆盖，未做设备级
  故障注入。
- **跨挂载 rename 回退路径**：`filesDir` 通常在单一分区，回退分支未在真实设备触发。
- **F-2 的 deb 锁生成**：`build-rootfs.sh` 需要 root/debootstrap/chroot 环境，本机未执行完整构建；锁文件
  由首次真实构建生成后提交。锁比对已覆盖 deb 版本集合、缓存 deb 哈希与 Node 哈希（`build-rootfs.sh` 3.0），
  但尚无真实 lock 可供端到端验证。
