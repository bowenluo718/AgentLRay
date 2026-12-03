// 批次四 H-2：借码层 src/ 的哈希 pin。
//
// 目的：`lib/dsh/vendor/src` 是唯一人工维护的借码层；任何上游同步/裁剪之外的手改
// 都必须显式登记到 `pins.json`。本用例同时是 `npm test` 的一部分，因此未登记的
// 改动会让本地测试与 CI 一起变红。
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'verify-vendor.mjs');
const PINS = path.join(ROOT, 'lib', 'dsh', 'vendor', 'pins.json');

const load = () => import(path.join(ROOT, 'scripts', 'verify-vendor.mjs'));

test('vendor pins：磁盘 src/ 与 pins.json 完全一致', async () => {
  const { collectSrcHashes } = await load();
  const pins = JSON.parse(fs.readFileSync(PINS, 'utf8'));
  const actual = collectSrcHashes();

  assert.equal(pins.algorithm, 'sha256');
  assert.equal(pins.scope, 'src/');
  assert.ok(pins.upstream.commit, 'pins.json 应记录上游 commit');
  assert.deepEqual(actual, pins.files, 'src/ 有未登记改动：确认后运行 node scripts/verify-vendor.mjs --update');
  assert.ok(Object.keys(actual).length >= 30, `src/ 文件数异常：${Object.keys(actual).length}`);
});

test('vendor pins：diffPins 识别 changed / missing / extra', async () => {
  const { diffPins } = await load();
  const expected = { 'src/a.ts': 'aaa', 'src/b.ts': 'bbb', 'src/c.ts': 'ccc' };
  const actual = { 'src/a.ts': 'aaa', 'src/b.ts': 'XXX', 'src/d.ts': 'ddd' };
  assert.deepEqual(diffPins(expected, actual), {
    missing: ['src/c.ts'],
    extra: ['src/d.ts'],
    changed: ['src/b.ts'],
  });
  assert.deepEqual(diffPins(expected, expected), { missing: [], extra: [], changed: [] });
});

test('vendor pins：--check 通过时 exit 0 且输出 PASS', () => {
  const res = spawnSync(process.execPath, [SCRIPT, '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /PASS: vendor src matches pins/);
});

test('vendor pins：--json 输出机器可读结构', () => {
  const res = spawnSync(process.execPath, [SCRIPT, '--json'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const doc = JSON.parse(res.stdout);
  assert.equal(doc.ok, true);
  assert.deepEqual(doc.changed, []);
  assert.deepEqual(doc.missing, []);
  assert.deepEqual(doc.extra, []);
});
