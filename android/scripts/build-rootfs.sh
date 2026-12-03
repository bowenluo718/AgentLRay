#!/usr/bin/env bash
# 最小 rootfs 构建（design-android-mobile-app §6.1）。
#
# 需要在 Linux（或 docker）中有 root/debootstrap/chroot/qemu-user（交叉架构时）：
#   bash scripts/build-rootfs.sh arm64
#   bash scripts/build-rootfs.sh x86_64
#
# 产物：android/build/rootfs/<abi>/ 与 assets/runtime/rootfs-<abi>.tgz(+manifest)
#
# 说明：
# - Ubuntu bookworm minbase + Node 官方 linux-<arch> tarball（Node ≥22.15，满足 require(esm)
#   与全局 WebSocket；见 §2.3）；
# - 预创建 PRoot bind target（/opt/agentlray、/home/agentlray/.agentlray）；
# - ldd 校验 node 动态依赖；rootfs 目标体积 150–250MB。
set -euo pipefail

ABI="${1:-arm64}"
UPDATE_LOCK=0
for arg in "${@:2}"; do
  case "$arg" in
    --update-lock) UPDATE_LOCK=1 ;;
    -h|--help)
      echo "用法：$0 <arm64|x86_64> [--update-lock]"
      echo "  --update-lock  重新生成 android/scripts/rootfs-lock.json（deb 版本 + Node 哈希）"
      exit 0
      ;;
    *) echo "未知参数：$arg（见 --help）" >&2; exit 2 ;;
  esac
done
case "$ABI" in
  arm64)   DEB_ARCH="arm64"; NODE_ARCH="arm64";;
  x86_64)  DEB_ARCH="amd64"; NODE_ARCH="x64";;
  *) echo "用法：$0 <arm64|x86_64> [--update-lock]"; exit 2;;
esac

NODE_VERSION="${NODE_VERSION:-22.15.0}"   # ≥22.15：Node 22 LTS；可覆盖为 24.x
UBUNTU_SUITE="${UBUNTU_SUITE:-bookworm}"
MIRROR="${UBUNTU_MIRROR:-http://ports.ubuntu.com/ubuntu-ports}"  # amd64 用 archive.ubuntu.com
if [ "$DEB_ARCH" = "amd64" ]; then MIRROR="${UBUNTU_MIRROR:-http://archive.ubuntu.com/ubuntu}"; fi

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BUILD_DIR="$REPO_ROOT/android/build/rootfs/$ABI"
ROOTFS="$BUILD_DIR/rootfs"
ASSETS="$REPO_ROOT/android/android/app/src/main/assets/runtime"

echo "==> 构建 rootfs（abi=$ABI, suite=$UBUNTU_SUITE, node=$NODE_VERSION）"
rm -rf "$BUILD_DIR"
mkdir -p "$ROOTFS"

# 1) debootstrap minbase
debootstrap --arch="$DEB_ARCH" --variant=minbase "$UBUNTU_SUITE" "$ROOTFS" "$MIRROR"

# 2) 最小运行依赖
chroot "$ROOTFS" /usr/bin/env DEBIAN_FRONTEND=noninteractive apt-get update
chroot "$ROOTFS" /usr/bin/env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  libstdc++6 ca-certificates tzdata

# 2.1) 构建可复现（H-4）：记录本次 deb 版本与下载缓存哈希。
# 锁比对在 Node 哈希就绪后统一执行（见 3.0），确保 deb 与 Node 输入都参与。
LOCK_FILE="$REPO_ROOT/android/scripts/rootfs-lock.json"
chroot "$ROOTFS" dpkg-query -W -f='${Package}\t${Version}\n' | sort > "$BUILD_DIR/packages.actual"
# 下载缓存中保留的 deb 逐个哈希，作为 SHA256SUMS pin 的可复算来源。
DEB_SUMS="$BUILD_DIR/debs.sha256"
: > "$DEB_SUMS"
if [ -d "$ROOTFS/var/cache/apt/archives" ]; then
  ( cd "$ROOTFS/var/cache/apt/archives" && sha256sum -- *.deb 2>/dev/null || true ) > "$DEB_SUMS"
fi
chroot "$ROOTFS" apt-get clean
rm -rf "$ROOTFS/var/lib/apt/lists/"*

# 3) 官方 Node 二进制
NODE_TAR="node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz"
NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/${NODE_TAR}"
echo "==> 下载 $NODE_URL"
curl -fsSL "$NODE_URL" -o "$BUILD_DIR/$NODE_TAR"
NODE_SHA="$(sha256sum "$BUILD_DIR/$NODE_TAR" | awk '{print $1}')"
echo "    node tarball sha256=$NODE_SHA"

# 3.0) 锁比对（H-4）：deb 版本集合、缓存 deb 哈希、Node 哈希任一漂移即失败。
if [ -f "$LOCK_FILE" ] && [ "$UPDATE_LOCK" -eq 0 ]; then
  if ! node -e '
    const fs = require("fs");
    const lock = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const lines = (file) => fs.readFileSync(file, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
    const pkgLock = new Set((lock.packages || []).map((p) => `${p.name}\t${p.version}`));
    const pkgActual = new Set(lines(process.argv[2]));
    const pkgDrift = [...pkgLock].filter((line) => !pkgActual.has(line))
      .concat([...pkgActual].filter((line) => !pkgLock.has(line)))
      .map((line) => `pkg ${line}`);
    const debLock = new Map((lock.debs || []).map((d) => [d.file, String(d.sha256).toLowerCase()]));
    const debActual = new Map(lines(process.argv[3]).map((line) => {
      const match = line.match(/^([0-9a-fA-F]{64})\s+(.+)$/);
      return match ? [match[2], match[1].toLowerCase()] : null;
    }).filter(Boolean));
    const debDrift = [];
    for (const [file, sha] of debLock) {
      if (!debActual.has(file)) debDrift.push(`deb missing ${file}`);
      else if (debActual.get(file) !== sha) debDrift.push(`deb changed ${file}`);
    }
    for (const file of debActual.keys()) if (!debLock.has(file)) debDrift.push(`deb extra ${file}`);
    const nodeDrift = lock.nodeSha256 && String(lock.nodeSha256).toLowerCase() !== String(process.argv[4]).toLowerCase()
      ? [`node sha256 ${lock.nodeSha256} != ${process.argv[4]}`] : [];
    const drift = [...pkgDrift, ...debDrift, ...nodeDrift];
    if (drift.length) {
      console.error(`rootfs 输入与 ${process.argv[1]} 不一致：`);
      for (const line of drift.slice(0, 20)) console.error(`  ${line}`);
      process.exit(1);
    }
  ' "$LOCK_FILE" "$BUILD_DIR/packages.actual" "$DEB_SUMS" "$NODE_SHA"; then
    die "rootfs 输入漂移（镜像内容已变）。确认后运行：$0 $ABI --update-lock"
  fi
  echo "  rootfs 输入与 lock 一致：$(basename "$LOCK_FILE")"
fi

# 3.1) baseId（F-2）：由 rootfs 实际输入（含 deb 版本/哈希）推导，不含 app 版本号。
BASE_ID="$(node "$REPO_ROOT/android/scripts/rootfs-base-id.mjs" \
  --abi "$ABI" --suite "$UBUNTU_SUITE" --mirror "$MIRROR" \
  --packages "libstdc++6,ca-certificates,tzdata" \
  --package-versions-file "$BUILD_DIR/packages.actual" \
  --deb-sums-file "$DEB_SUMS" \
  --node "$NODE_VERSION" --node-sha256 "$NODE_SHA")"
echo "    baseId=$BASE_ID"

# 3.2) 写入/更新 deb 锁（H-4）。锁只记录版本与 Node 哈希，不记录构建时间。
if [ "$UPDATE_LOCK" -eq 1 ] || [ ! -f "$LOCK_FILE" ]; then
  node -e '
    const fs = require("fs");
    const rows = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map((line) => {
      const [name, version] = line.split("\t");
      return { name, version };
    });
    const debs = fs.readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((line) => {
      const [sha256, file] = line.trim().split(/\s+/);
      return { file, sha256 };
    });
    fs.writeFileSync(process.argv[3], `${JSON.stringify({
      suite: process.argv[4], mirror: process.argv[5], nodeVersion: process.argv[6],
      nodeSha256: process.argv[7], packages: rows, debs,
    }, null, 2)}\n`);
  ' "$BUILD_DIR/packages.actual" "$DEB_SUMS" "$LOCK_FILE" \
    "$UBUNTU_SUITE" "$MIRROR" "$NODE_VERSION" "$NODE_SHA"
  echo "  已写入 deb 锁：$LOCK_FILE"
fi
tar -xJf "$BUILD_DIR/$NODE_TAR" -C "$ROOTFS/usr/local" --strip-components=1

# 4) 预创建 bind target（§4.2：-b 目标必须存在）
mkdir -p "$ROOTFS/opt/agentlray" "$ROOTFS/home/agentlray/.agentlray"

# 4.1) DNS 兜底：debootstrap minbase 留下的 /etc/resolv.conf 为空（或指向 systemd-resolved
#      stub 127.0.0.53），PRoot 内没有 systemd-resolved 填充它 → glibc getaddrinfo 报
#      EAI_AGAIN，dsh 等一切出站域名解析失败（见 change-dsh-providers-error-and-logging §8）。
#      这里写入阿里公共 DNS 作为兜底；运行时 NodeRuntimeManager 会用 Android 宿主 DNS 覆盖它。
#      只放一个 nameserver：国内移动网络访问 8.8.8.8 常被丢包，多一个只会让解析多等一轮超时。
#      注意：必须是普通文件（不能用 symlink 到 host 的 resolv.conf，PRoot 内不可达）。
rm -f "$ROOTFS/etc/resolv.conf"
cat > "$ROOTFS/etc/resolv.conf" <<'EOF'
# AgentLRay 兜底 DNS（构建期写入；运行时由宿主 DNS 覆盖）
nameserver 223.5.5.5
options timeout:2 attempts:2
EOF

# 5) 校验 node 动态依赖
echo "==> ldd /usr/local/bin/node"
chroot "$ROOTFS" ldd /usr/local/bin/node > "$BUILD_DIR/ldd-node.txt" || true
cat "$BUILD_DIR/ldd-node.txt"

# 6) 打包（tar + gzip；manifest sha256 供 RootfsInstaller 校验）
mkdir -p "$ASSETS"
INPUTS_JSON="$BUILD_DIR/inputs.json"
node -e '
  const fs = require("fs");
  const lines = (file) => fs.readFileSync(file, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
  fs.writeFileSync(process.argv[1], `${JSON.stringify({
    abi: process.argv[2], suite: process.argv[3], mirror: process.argv[4],
    packages: process.argv[5].split(","), nodeVersion: process.argv[6],
    nodeSha256: process.argv[7], baseId: process.argv[8],
    packageVersions: lines(process.argv[9]),
    debSha256: lines(process.argv[10]),
  }, null, 2)}\n`);
' "$INPUTS_JSON" "$ABI" "$UBUNTU_SUITE" "$MIRROR" "libstdc++6,ca-certificates,tzdata" "$NODE_VERSION" "$NODE_SHA" "$BASE_ID" \
  "$BUILD_DIR/packages.actual" "$DEB_SUMS"
node "$REPO_ROOT/android/scripts/package-runtime.mjs" \
  --src "$ROOTFS" \
  --out "$ASSETS/rootfs-${ABI}.tgz" \
  --manifest "$ASSETS/rootfs-${ABI}.manifest.json" \
  --inputs "$INPUTS_JSON" \
  --base-id "$BASE_ID" \
  --version "node${NODE_VERSION}-${UBUNTU_SUITE}-${ABI}"

echo "==> 完成：$ASSETS/rootfs-${ABI}.tgz"
du -sh "$ASSETS/rootfs-${ABI}.tgz" || true
