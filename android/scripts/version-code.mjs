#!/usr/bin/env node
// Android versionCode 推导（批次四 G-1）。
//
// versionName 是唯一人工维护的版本字段；versionCode 由语义化版本推导：
//   major*1_000_000 + minor*1_000 + patch
//   0.1.1 → 1001；1.2.3 → 1002003
// 同一 versionName 下 versionCode 稳定，升版本必然递增；不需要手写、也不会因
// 构建时间/次数漂移。build-apk.sh 调用本脚本并把结果作为 -PversionCode 注入 Gradle。
//
// 用法：
//   node android/scripts/version-code.mjs                 # 读取 build.gradle 的 versionName
//   node android/scripts/version-code.mjs --version 1.2.3 # 指定 versionName
//   node android/scripts/version-code.mjs --json
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_GRADLE = path.join(SCRIPT_DIR, '..', 'android', 'app', 'build.gradle');

/** 解析语义化版本的前三段；非数字段按 0 处理。 */
export function parseVersion(name) {
  const parts = String(name)
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .slice(0, 3)
    .map((part) => (/^\d+$/.test(part) ? Number(part) : 0));
  while (parts.length < 3) parts.push(0);
  return parts;
}

/** versionName → versionCode（Android int 范围内）。 */
export function versionCodeOf(name) {
  const [major, minor, patch] = parseVersion(name);
  return major * 1_000_000 + minor * 1_000 + patch;
}

/** 从 build.gradle 解析 `def APP_VERSION_NAME = "x.y.z"`；找不到返回 null。 */
export function versionNameFromGradle(file = DEFAULT_GRADLE) {
  const text = readFileSync(file, 'utf8');
  return text.match(/^\s*def\s+APP_VERSION_NAME\s*=\s*"([^"]+)"/m)?.[1] ?? null;
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const versionFlag = args.indexOf('--version');
  const explicit = versionFlag >= 0 ? args[versionFlag + 1] : null;
  const versionName = explicit || versionNameFromGradle();
  if (!versionName) {
    process.stderr.write('无法解析 versionName：请用 --version <x.y.z> 指定，或在 build.gradle 中声明 APP_VERSION_NAME。\n');
    process.exitCode = 2;
    return;
  }
  const versionCode = versionCodeOf(versionName);
  if (!Number.isSafeInteger(versionCode) || versionCode < 0 || versionCode > 2_100_000_000) {
    process.stderr.write(`versionCode 超出 Android 允许范围：${versionCode}（versionName=${versionName}）\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(json ? `${JSON.stringify({ versionName, versionCode })}\n` : `${versionCode}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
