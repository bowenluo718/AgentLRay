#!/usr/bin/env node
// 运行时层打包（design-android-mobile-app §6.1/§6.2）：把 staging 目录压成 .tgz 并生成
// SHA-256 清单（RootfsInstaller 启动前校验，防解压损坏/篡改）。
//
// 用法：
//   node scripts/package-runtime.mjs --src <dir> --out <file.tgz> --manifest <file.json> [--version <v>]
//
// 依赖系统 `tar`（GNU tar 支持 --gzip，或回退 `tar | gzip` 管道）。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 是否 GNU tar（确定性参数 --sort/--mtime/--owner 只在 GNU tar 上可用）。 */
function hasGnuTar() {
  const res = spawnSync('tar', ['--version'], { encoding: 'utf8' });
  return res.status === 0 && /GNU tar/.test(res.stdout || '');
}

/** 压缩目录为 .tgz（先 tar 后 gzip；Android 内置 GZIPInputStream，零原生依赖）。
 *  说明：原设计用 .tgz + zstd-jni，但 zstd-jni 无 Android ABI 分类器（linux_aarch64 为
 *  glibc，bionic 无法加载），故按 design「解压兼容性兜底」改用 gzip。
 *
 *  可复现（H-4）：GNU tar 下固定排序、mtime、owner/group；gzip 用 `-n` 去掉文件名与
 *  时间戳。同内容两次构建得到相同 sha256。非 GNU tar 环境退回普通 tar（仅提示）。 */
export function compressRuntime(srcDir, outFile) {
  if (!fs.existsSync(path.join(srcDir))) {
    throw new Error(`源目录不存在：${srcDir}`);
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const tmpTar = `${outFile}.tmp.tar`;
  // 1) tar（不依赖 GNU tar 扩展，兼容 busybox/toybox tar）
  const deterministic = hasGnuTar();
  const tarArgs = deterministic
    ? ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-cf', tmpTar, '-C', srcDir, '.']
    : ['-cf', tmpTar, '-C', srcDir, '.'];
  if (!deterministic) {
    console.warn('⚠ 未检测到 GNU tar：无法固定 mtime/owner，产物哈希可能不可复现');
  }
  const tarRes = spawnSync('tar', tarArgs, { stdio: 'inherit' });
  if (tarRes.status !== 0) {
    throw new Error(`tar 打包失败（status=${tarRes.status}）`);
  }
  try {
    if (fs.existsSync(outFile)) fs.rmSync(outFile, { force: true });
    // 2) gzip 压缩（-9 最高压缩；-n 去掉文件名/时间戳；-f 覆盖）。
    let gzRes = spawnSync('gzip', ['-9', '-n', '-f', tmpTar], { stdio: 'inherit' });
    if (gzRes.status !== 0 && fs.existsSync(tmpTar)) {
      // 少数 gzip 实现不支持 -n：退回普通压缩（哈希不再可复现）。
      console.warn('⚠ gzip 不支持 -n，退回普通压缩：产物哈希可能不可复现');
      gzRes = spawnSync('gzip', ['-9', '-f', tmpTar], { stdio: 'inherit' });
    }
    if (gzRes.status !== 0) {
      throw new Error(`gzip 压缩失败（status=${gzRes.status}）`);
    }
    fs.renameSync(`${tmpTar}.gz`, outFile);
  } finally {
    if (fs.existsSync(tmpTar)) fs.rmSync(tmpTar, { force: true });
    if (fs.existsSync(`${tmpTar}.gz`)) fs.rmSync(`${tmpTar}.gz`, { force: true });
  }
  return outFile;
}

/** 流式计算文件 SHA-256（hex）。 */
export function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/** 写清单 JSON。 */
export async function writeManifest(manifestFile, { version, ...rest }) {
  const payload = { version, ...rest };
  fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
  fs.writeFileSync(manifestFile, `${JSON.stringify(payload, null, 2)}\n`);
  return payload;
}

/**
 * 构建输入的稳定哈希（H-4）：同一组输入 → 同一值，与键序无关。
 * rootfs 清单用它的前 16 位拼 `runtimeVersion`，作为「构建可复现」的可比对标识。
 */
export function computeInputsSha256(inputs) {
  const canonical = (value) => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, canonical(value[key])])
      );
    }
    return value;
  };
  return createHash('sha256').update(JSON.stringify(canonical(inputs ?? {}))).digest('hex');
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      out[key] = val;
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const src = args.src;
  const out = args.out;
  const manifest = args.manifest;
  if (!src || !out || !manifest) {
    console.error('用法：package-runtime.mjs --src <dir> --out <file.tgz> --manifest <file.json> [--version <v>] [--inputs <file.json>]');
    process.exit(2);
  }
  compressRuntime(src, out);
  const digest = await sha256(out);
  const version = args.version && args.version !== 'true' ? args.version : 'dev';
  let inputs = {};
  if (args.inputs && args.inputs !== 'true') {
    inputs = JSON.parse(fs.readFileSync(args.inputs, 'utf8'));
  }
  const inputsSha256 = computeInputsSha256(inputs);
  const runtimeVersion = `${version}+${inputsSha256.slice(0, 16)}`;
  const baseId = args['base-id'] && args['base-id'] !== 'true' ? args['base-id'] : undefined;
  await writeManifest(manifest, {
    version,
    ...(baseId ? { baseId } : {}),
    sha256: digest,
    size: fs.statSync(out).size,
    inputsSha256,
    runtimeVersion,
    inputs,
  });
  console.log(
    `✔ ${path.basename(out)}  sha256=${digest}  size=${(fs.statSync(out).size / 1e6).toFixed(1)}MB  runtimeVersion=${runtimeVersion}`
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
