// 批次四 H-1：claims 复算门禁的比对规则。
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const load = () => import(path.join(__dirname, '..', 'scripts', 'verify-claims.mjs'));

test('matchExpectation：equals 精确匹配（去首尾空白）', async () => {
  const { matchExpectation } = await load();
  assert.equal(matchExpectation('  7 platforms  \n', { equals: '7 platforms' }), null);
  assert.match(matchExpectation('6 platforms', { equals: '7 platforms' }), /期望等于/);
});

test('matchExpectation：contains 全部命中才通过', async () => {
  const { matchExpectation } = await load();
  assert.equal(matchExpectation('tests 900\npass 900\nfail 0', { contains: ['tests 900', 'fail 0'] }), null);
  assert.match(matchExpectation('tests 900\npass 900\nfail 1', { contains: ['fail 0'] }), /期望包含/);
});

test('matchExpectation：缺少 expect 规则视为失败', async () => {
  const { matchExpectation } = await load();
  assert.match(matchExpectation('x', null), /缺失/);
  assert.match(matchExpectation('x', {}), /既无 equals 也无 contains/);
});

test('extractTapSummary：只保留 tests/pass/fail 汇总行', async () => {
  const { extractTapSummary } = await load();
  const text = ['✔ some test', 'ℹ tests 922', 'ℹ suites 37', 'ℹ pass 922', 'ℹ fail 0', 'trailing'].join('\n');
  assert.equal(extractTapSummary(text), 'ℹ tests 922\nℹ pass 922\nℹ fail 0');
});

test('parseArgs：--skip / --only / --stdout-file', async () => {
  const { parseArgs } = await load();
  const args = parseArgs(['--skip', 'a,b', '--only', 'test-count', '--stdout-file', '/tmp/tap.log']);
  assert.deepEqual([...args.skip], ['a', 'b']);
  assert.deepEqual([...args.only], ['test-count']);
  assert.equal(args.stdoutFile, '/tmp/tap.log');
  assert.equal(parseArgs([]).only, null);
});
