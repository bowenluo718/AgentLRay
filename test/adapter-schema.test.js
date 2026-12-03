// 批次四 H-3：适配器契约机器化。
//
// `schema/platform-adapter.schema.json` 是适配器字段与错误码的机器可读文档；本用例保证
// 它与加载器常量不漂移，并验证 `agentlray platform validate` 的稳定错误码与 JSON Pointer。
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const { validateAdapter, ID_RE, REQUIRED_FUNCS, ADAPTER_ERROR } = require('../lib/platforms/loader');

const SCHEMA_PATH = path.join(__dirname, '..', 'schema', 'platform-adapter.schema.json');
const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));

const base = () => ({ id: 'demo', label: 'Demo', defaultDir: () => '', getSession: async () => null });

test('adapter schema：必需字段与加载器 REQUIRED_FUNCS 一致', () => {
  assert.deepEqual([...schema.required].sort(), [...REQUIRED_FUNCS, 'id', 'label'].sort());
  for (const fn of REQUIRED_FUNCS) assert.equal(schema.properties[fn].type, 'function');
});

test('adapter schema：id 正则与加载器 ID_RE 一致', () => {
  assert.equal(schema.properties.id.pattern, ID_RE.source);
});

test('adapter schema：错误码与 ADAPTER_ERROR 一一对应', () => {
  const declared = Object.keys(schema.$defs.errorCodes.properties).sort();
  assert.deepEqual(declared, Object.values(ADAPTER_ERROR).sort());
  assert.equal(new Set(Object.values(ADAPTER_ERROR)).size, Object.values(ADAPTER_ERROR).length);
});

test('adapter schema：每个平台适配器文件都可被加载器校验通过', async () => {
  const { PLATFORMS } = require('../lib/platforms');
  const ids = Object.keys(PLATFORMS);
  assert.ok(ids.length > 0);
  // 传入空 catalog 只校验形状，不触发同 id 冲突。
  for (const id of ids) {
    const check = validateAdapter(PLATFORMS[id], new Map());
    assert.deepEqual(check, { ok: true }, `${id}: ${JSON.stringify(check)}`);
  }
});

test('validateAdapter：失败时携带稳定 code 与 JSON Pointer path', () => {
  const cases = [
    [null, ADAPTER_ERROR.NOT_OBJECT, ''],
    [{ ...base(), id: 'Bad_ID' }, ADAPTER_ERROR.INVALID_ID, '/id'],
    [{ ...base(), getSession: undefined }, ADAPTER_ERROR.MISSING_FUNCTION, '/getSession'],
    [{ ...base(), defaultDir: 'nope' }, ADAPTER_ERROR.MISSING_FUNCTION, '/defaultDir'],
    [{ ...base(), label: 42 }, ADAPTER_ERROR.INVALID_LABEL, '/label'],
  ];
  for (const [adapter, code, pointer] of cases) {
    const r = validateAdapter(adapter, new Map());
    assert.equal(r.ok, undefined);
    assert.equal(r.code, code);
    assert.equal(r.path, pointer);
    assert.equal(typeof r.error, 'string');
  }
});

test('validateAdapter：同 id 占用（未声明替代）→ idConflict @ /id；声明替代放行', () => {
  const catalog = new Map([['codex', { adapter: { id: 'codex' }, origin: 'package' }]]);
  const adapter = { ...base(), id: 'codex' };
  const r = validateAdapter(adapter, catalog);
  assert.equal(r.code, ADAPTER_ERROR.ID_CONFLICT);
  assert.equal(r.path, '/id');
  assert.deepEqual(validateAdapter(adapter, catalog, { replaced: new Set(['codex']) }), { ok: true });
});
