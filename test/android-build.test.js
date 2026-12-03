// 批次四 H-4（构建可复现）与 F-2 / G-1（版本标记）：Android 构建脚本的纯函数与脚本契约。
//
// - `computeInputsSha256`：同输入同哈希（键序无关）→ 清单 runtimeVersion 可复算。
// - `computeBaseId`：rootfs baseId 只由构建输入决定，不含 app 版本号。
// - `versionCodeOf`：versionName 是唯一人工维护的版本字段，versionCode 由其推导。
// - build-apk.sh：签名清单（apksigner v1/v2/v3 + 证书一致）与 dist/ 产物落点。
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const importEsm = (rel) => import(path.join(ROOT, rel));

test('computeInputsSha256：键序无关、值变化即变', async () => {
  const { computeInputsSha256 } = await importEsm('android/scripts/package-runtime.mjs');
  const a = computeInputsSha256({ abi: 'arm64', node: { version: '22.15.0', sha: 'x' }, packages: ['b', 'a'] });
  const b = computeInputsSha256({ packages: ['b', 'a'], node: { sha: 'x', version: '22.15.0' }, abi: 'arm64' });
  const c = computeInputsSha256({ abi: 'arm64', node: { version: '22.15.1', sha: 'x' }, packages: ['b', 'a'] });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('computeBaseId：packages 去重排序、sha 大小写无关；输入变化即变', async () => {
  const { computeBaseId } = await importEsm('android/scripts/rootfs-base-id.mjs');
  const base = { abi: 'arm64', suite: 'bookworm', mirror: 'http://m', nodeVersion: '22.15.0', nodeSha256: 'ABCD' };
  const a = computeBaseId({ ...base, packages: ['tzdata', 'libstdc++6', 'tzdata'] });
  const b = computeBaseId({ ...base, nodeSha256: 'abcd', packages: ['libstdc++6', 'tzdata'] });
  assert.equal(a, b);
  assert.notEqual(a, computeBaseId({ ...base, nodeSha256: 'abcd', packages: ['libstdc++6'] }));
  assert.notEqual(
    a,
    computeBaseId({ ...base, nodeSha256: 'abcd', suite: 'noble', packages: ['libstdc++6', 'tzdata'] })
  );
});

test('versionCodeOf：语义化版本单调递增，0.1.1 → 1001', async () => {
  const { versionCodeOf, parseVersion } = await importEsm('android/scripts/version-code.mjs');
  assert.equal(versionCodeOf('0.1.1'), 1001);
  assert.equal(versionCodeOf('v1.2.3'), 1002003);
  assert.equal(versionCodeOf('2.0.0-rc1'), 2000000);
  assert.deepEqual(parseVersion('1.2'), [1, 2, 0]);
  assert.ok(versionCodeOf('0.1.2') > versionCodeOf('0.1.1'));
  assert.ok(versionCodeOf('0.2.0') > versionCodeOf('0.1.999'));
  assert.ok(versionCodeOf('1.0.0') > versionCodeOf('0.999.999'));
});

test('version-code 脚本：从 build.gradle 的 APP_VERSION_NAME 推导，与 Gradle 内联算法一致', async () => {
  const { versionNameFromGradle, versionCodeOf } = await importEsm('android/scripts/version-code.mjs');
  const { spawnSync } = require('node:child_process');
  const res = spawnSync(process.execPath, [path.join(ROOT, 'android/scripts/version-code.mjs'), '--json'], {
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  const doc = JSON.parse(res.stdout);
  const gradleText = fs.readFileSync(path.join(ROOT, 'android/android/app/build.gradle'), 'utf8');
  assert.match(gradleText, new RegExp(`def APP_VERSION_NAME = "${doc.versionName.replace(/\./g, '\\.')}"`));
  assert.equal(doc.versionCode, versionCodeOf(doc.versionName));
  assert.equal(versionNameFromGradle(), doc.versionName);
  // Gradle 不再手写 versionCode。
  assert.doesNotMatch(gradleText, /^\s*versionCode \d+/m);
  assert.match(gradleText, /^\s*versionCode appVersionCode$/m);
});

test('build-apk.sh：签名清单 v2/v3 + 证书一致，失败不产出 dist/', () => {
  const script = fs.readFileSync(path.join(ROOT, 'android/scripts/build-apk.sh'), 'utf8');
  assert.match(script, /verify --verbose --print-certs/);
  assert.match(script, /for scheme in v2 v3; do/);
  assert.match(script, /Verified using \$\{scheme\} scheme/);
  assert.match(script, /APKSIGNER_CERT_SHA256/);
  assert.match(script, /last-release-cert\.sha256/);
  assert.match(script, /build\/dist/);
  // 签名校验必须在拷贝到 dist/ 之前。
  const verifyAt = script.indexOf('verify --verbose --print-certs');
  const distAt = script.indexOf('DIST_DIR="$ANDROID_ROOT/build/dist"');
  assert.ok(verifyAt > 0 && distAt > verifyAt, '签名校验应先于 dist/ 产物');
});

test('build-rootfs.sh：lock 比对、baseId、inputs 传递给打包脚本', () => {
  const script = fs.readFileSync(path.join(ROOT, 'android/scripts/build-rootfs.sh'), 'utf8');
  assert.match(script, /--update-lock/);
  assert.match(script, /rootfs-lock\.json/);
  assert.match(script, /rootfs-base-id\.mjs/);
  assert.match(script, /--base-id/);
  assert.match(script, /--inputs/);
});
