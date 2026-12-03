#!/usr/bin/env node
// rootfs baseId 计算（批次四 F-2）。
//
// baseId 只由 rootfs 的构建输入决定，不含 app 版本号：
//   baseId = sha256(JSON([abi, ubuntuSuite, mirror, packages, nodeVersion, nodeSha256]))
// RootfsInstaller 以 baseId 作为 rootfs 的版本标记：APK 升级但 baseId 不变 → rootfs
// 原样保留（用户装进 rootfs 的包与配置不丢）；输入变化 → 整体重建。
//
// 用法：
//   node android/scripts/rootfs-base-id.mjs --abi arm64 --suite bookworm \
//       --mirror http://ports.ubuntu.com/ubuntu-ports --packages libstdc++6,ca-certificates,tzdata \
//       --node 22.15.0 --node-sha256 <hex>
// 输出：单行 baseId（hex）。
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 构建输入的规范化序列化 → baseId。字段顺序固定，packages 去重排序。 */
export function computeBaseId({ abi, suite, mirror, packages, nodeVersion, nodeSha256 }) {
  const normalized = {
    abi: String(abi),
    suite: String(suite),
    mirror: String(mirror),
    packages: [...new Set((packages || []).map((p) => String(p).trim()).filter(Boolean))].sort(),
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
      nodeVersion: args.node,
      nodeSha256: args['node-sha256'],
    })}\n`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
