#!/usr/bin/env node
// 借码层（lib/dsh/vendor）完整性校验（批次四 H-2）。
//
// 只钉 `src/`：`src/` 是唯一人工维护的部分，`dist/` 是它的纯编译产物。
// `dist/` 的漂移用「重新编译 + git diff --exit-code」检查，而不是哈希——见 CI 的
// vendor job。哈希清单只回答一个问题：`src/` 是否在上游同步/裁剪之外被手改而未登记。
//
// 用法：
//   node scripts/verify-vendor.mjs            # 默认 --check
//   node scripts/verify-vendor.mjs --check    # 与 pins.json 比对，漂移则 exit 1
//   node scripts/verify-vendor.mjs --update   # 重新生成 pins.json（人工确认后提交）
//   node scripts/verify-vendor.mjs --json     # 机器可读输出
//
// pins.json 的 upstream 元数据在 --update 时保留；首次生成时从 README 的
// 「上游仓库 / 上游 commit」表解析。
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const VENDOR_DIR = path.join(ROOT, 'lib', 'dsh', 'vendor');
export const SRC_DIR = path.join(VENDOR_DIR, 'src');
export const PINS_FILE = path.join(VENDOR_DIR, 'pins.json');
const VENDOR_README = path.join(VENDOR_DIR, 'README.md');

/** 流式/一次性计算文件 SHA-256（hex）。vendor 源码均为小文件，一次读取即可。 */
export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** 递归收集 src/ 下全部文件，返回 { 'src/<rel>': sha256 }，按路径排序。 */
export function collectSrcHashes(srcDir = SRC_DIR) {
  const out = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out[path.relative(VENDOR_DIR, full).split(path.sep).join('/')] = sha256File(full);
      }
    }
  };
  if (!statSync(srcDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`vendor 源码目录不存在：${srcDir}`);
  }
  walk(srcDir);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** 比较期望（pins）与实际（磁盘）。返回三类差异，均为文件路径数组。 */
export function diffPins(expected, actual) {
  const missing = []; // pins 有、磁盘无
  const extra = []; // 磁盘有、pins 无
  const changed = []; // 两边都有但哈希不同
  for (const [file, hash] of Object.entries(expected)) {
    if (!(file in actual)) missing.push(file);
    else if (actual[file] !== hash) changed.push(file);
  }
  for (const file of Object.keys(actual)) {
    if (!(file in expected)) extra.push(file);
  }
  return { missing: missing.sort(), extra: extra.sort(), changed: changed.sort() };
}

/** 从 README 的上游来源表解析 { repo, commit }；解析不到则返回空对象。 */
export function upstreamFromReadme() {
  let text = '';
  try {
    text = readFileSync(VENDOR_README, 'utf8');
  } catch {
    return {};
  }
  const repo = text.match(/https:\/\/github\.com\/[^\s)|]+/)?.[0] ?? null;
  const commit = text.match(/上游 commit \| `([0-9a-f]{7,40})`/)?.[1] ?? null;
  return { ...(repo ? { repo } : {}), ...(commit ? { commit } : {}) };
}

export function buildPins({ upstream = {}, files }) {
  return {
    algorithm: 'sha256',
    scope: 'src/',
    upstream,
    files,
  };
}

/** 读取 pins.json；缺失或损坏返回 null。 */
export function readPins(pinsFile = PINS_FILE) {
  try {
    return JSON.parse(readFileSync(pinsFile, 'utf8'));
  } catch {
    return null;
  }
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const update = args.includes('--update');
  const actual = collectSrcHashes();

  if (update) {
    const existing = readPins();
    const upstream =
      existing?.upstream && Object.keys(existing.upstream).length ? existing.upstream : upstreamFromReadme();
    const pins = buildPins({ upstream, files: actual });
    writeFileSync(PINS_FILE, `${JSON.stringify(pins, null, 2)}\n`);
    const line = `vendor pins updated: ${Object.keys(actual).length} files → ${path.relative(ROOT, PINS_FILE)}`;
    process.stdout.write(
      json ? `${JSON.stringify({ ok: true, updated: true, files: Object.keys(actual).length })}\n` : `${line}\n`
    );
    return;
  }

  const pins = readPins();
  if (!pins || !pins.files || typeof pins.files !== 'object') {
    process.stderr.write(`vendor pins 缺失或损坏：${path.relative(ROOT, PINS_FILE)}（运行 --update 生成）\n`);
    process.exitCode = 1;
    return;
  }
  const diff = diffPins(pins.files, actual);
  const drift = diff.missing.length + diff.extra.length + diff.changed.length;
  if (json) {
    process.stdout.write(`${JSON.stringify({ ok: drift === 0, files: Object.keys(actual).length, ...diff })}\n`);
  } else if (drift === 0) {
    process.stdout.write(`PASS: vendor src matches pins (${Object.keys(actual).length} files)\n`);
  } else {
    process.stderr.write('FAIL: vendor src 与 pins.json 不一致（未登记的上游同步/裁剪改动）\n');
    for (const file of diff.changed) process.stderr.write(`  changed: ${file}\n`);
    for (const file of diff.missing) process.stderr.write(`  missing: ${file}\n`);
    for (const file of diff.extra) process.stderr.write(`  extra:   ${file}\n`);
    process.stderr.write('  确认改动无误后运行 `node scripts/verify-vendor.mjs --update` 并提交 pins.json。\n');
  }
  process.exitCode = drift === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
