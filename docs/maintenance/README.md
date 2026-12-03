# docs/maintenance —— 契约文档索引

> 契约文档记录**某个具体并发/竞态/生命周期不变量**：基底 commit、不变量、边界（不覆盖什么）、
> 反证清单（怎么证明它坏了）、未验证项。粒度比 `docs/design/` 的设计文档更细，面向改动前
> 的核对与回归。
>
> 来源：`docs/.local/plan-benchmark-adoption-by-module.zh-CN.md` 批次四 H-5。

| 契约 | 主题 | 代码 |
| --- | --- | --- |
| [ensure-single-flight-contract.md](ensure-single-flight-contract.md) | `RootfsInstaller.ensure()` 单飞、版本标记与原子替换 | `android/.../RootfsInstaller.kt` |
