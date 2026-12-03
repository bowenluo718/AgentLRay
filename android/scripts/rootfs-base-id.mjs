#!/usr/bin/env node
// rootfs baseId 计算（批次四 F-2）。
//
// baseId 只由 rootfs 的构建输入决定，不含 app 版本号：
//   baseId = sha256(JSON([abi, ubuntuSuite, mirror, packages, packageVersions,
//                         debSha256, nodeVersion, nodeSha256]))
// `packageVersions`（dpkg-query 全量 name/version）与 `debSha256`（apt 缓存 deb 的
// sha256/file）是镜像内容的实际指纹：镜像重打包或依赖版本漂移都会改变 baseId，
// 从而让设备端整体重建 rootfs，而不是保留旧内容。
// RootfsInstaller 以 baseId 作为 rootfs 的版本标记：APK 升级但 baseId 不变 → rootfs
// 原样保留（用户装进 rootfs 的包与配置不丢）；输入变化 → 整体重建。
//
// 用法：
//   node android/scripts/rootfs-base-id.mjs --abi arm64 --suite bookworm \
//       --mirror http://ports.ubuntu.com/ubuntu-ports --packages libstdc++6,ca-certificates,tzdata \
//       --package-versions-file <dpkg-query 输出> --deb-sums-file <sha256sum 输出> \
//       --node 22.15.0 --node-sha256 <hex>
// 输出：单行 baseId（hex）。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 去空、去重、排序的字符串列表。 */
function normalizeList(values) {
  return [...new Set((values || []).map((value) => String(value).trim()).filter(Boolean))].sort();
}

/**
 * 把 `dpkg-query -W -f='${Package}\t${Version}\n'` 输出规范化为 "name\tversion"。
 * 兼容空格分隔与多余空白。
 */
export function normalizePackageVersions(text) {
  return normalizeList(
    String(text)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.split(/\s+/).slice(0, 2).join('\t'))
  );
}

/**
 * 把 `sha256sum -- *.deb` 输出规范化为 "sha256\tfile"。
 * 文件名允许包含空格：只按首个空白拆分哈希与文件名。
 */
export function normalizeDebSums(text) {
  return normalizeList(
    String(text)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const match = line.match(/^([0-9a-fA-F]{64})\s+(.+)$/);
        return match ? `${match[1].toLowerCase()}\t${match[2]}` : line.split(/\s+/).join('\t');
      })
  );
}

/** 构建输入的规范化序列化 → baseId。字段顺序固定，列表去重排序。 */
export function computeBaseId({
  abi,
  suite,
  mirror,
  packages,
  packageVersions,
  debSha256,
  nodeVersion,
  nodeSha256,
}) {
  const normalized = {
    abi: String(abi),
    suite: String(suite),
    mirror: String(mirror),
    packages: normalizeList(packages),
    packageVersions: normalizeList(packageVersions),
    debSha256: normalizeList(debSha256),
    nodeVersion: String(nodeVersion),
    nodeSha256: String(nodeSha256).toLowerCase(),
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
  }
  return out;
}

function readOptional(file) {
  if (!file) return '';
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const required = ['abi', 'suite', 'mirror', 'packages', 'node', 'node-sha256'];
  const missing = required.filter((key) => !args[key]);
  if (missing.length) {
    process.stderr.write(`缺少参数：${missing.map((k) => `--${k}`).join(' ')}\n`);
    process.exitCode = 2;
    return;
  }
  process.stdout.write(
    `${computeBaseId({
      abi: args.abi,
      suite: args.suite,
      mirror: args.mirror,
      packages: args.packages.split(','),
      packageVersions: normalizePackageVersions(readOptional(args['package-versions-file'])),
      debSha256: normalizeDebSums(readOptional(args['deb-sums-file'])),
      nodeVersion: args.node,
      nodeSha256: args['node-sha256'],
    })}\n`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
