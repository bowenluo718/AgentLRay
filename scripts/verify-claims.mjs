#!/usr/bin/env node
// claims.json 的复算门禁（批次四 H-1）。
//
// 读取 claims.json，逐条执行 check.cmd，并按 check.expect（equals / contains）比对
// stdout。任一失败 → exit 1。`--skip <id,id>` 可跳过已在其它 job 跑过的条目
// （如 test-count 已在 test job 跑过 npm test）。
//
// 用法：
//   node scripts/verify-claims.mjs
//   node scripts/verify-claims.mjs --skip test-count
//   node scripts/verify-claims.mjs --list
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** 按 expect 规则比对 stdout。返回 null 表示通过，否则返回失败原因。 */
export function matchExpectation(stdout, expect) {
  const text = String(stdout).trim();
  if (!expect || typeof expect !== 'object') return 'check.expect 缺失';
  if (typeof expect.equals === 'string' && text !== expect.equals.trim()) {
    return `期望等于：${expect.equals.trim()}\n实际：${text}`;
  }
  if (Array.isArray(expect.contains)) {
    const missing = expect.contains.filter((needle) => !text.includes(needle));
    if (missing.length) return `期望包含：${missing.join(' / ')}`;
  }
  if (typeof expect.equals !== 'string' && !Array.isArray(expect.contains)) {
    return 'check.expect 既无 equals 也无 contains';
  }
  return null;
}

function parseArgs(argv) {
  const out = { skip: new Set(), list: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--list') out.list = true;
    else if (argv[i] === '--skip' && argv[i + 1]) out.skip = new Set(argv[++i].split(',').filter(Boolean));
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const claims = JSON.parse(readFileSync(path.join(ROOT, 'claims.json'), 'utf8')).claims;
  const runnable = claims.filter((claim) => claim.check && claim.check.cmd);
  if (args.list) {
    for (const claim of runnable) process.stdout.write(`${claim.id}\n`);
    return;
  }

  const failures = [];
  let passed = 0;
  let skipped = 0;
  for (const claim of runnable) {
    if (args.skip.has(claim.id)) {
      skipped++;
      process.stdout.write(`SKIP ${claim.id}\n`);
      continue;
    }
    let stdout = '';
    let error = null;
    try {
      stdout = execSync(claim.check.cmd, {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: (claim.check.timeout ?? 120) * 1000,
        shell: true,
      });
    } catch (err) {
      error = `命令失败（exit=${err.status ?? '?'}）：${String(err.stderr || err.message)
        .trim()
        .slice(0, 2000)}`;
    }
    const mismatch = error ?? matchExpectation(stdout, claim.check.expect);
    if (mismatch) {
      failures.push({ id: claim.id, reason: mismatch });
      process.stdout.write(`FAIL ${claim.id}\n`);
    } else {
      passed++;
      process.stdout.write(`PASS ${claim.id}\n`);
    }
  }

  process.stdout.write(`\nclaims: ${passed} passed, ${failures.length} failed, ${skipped} skipped\n`);
  if (failures.length) {
    for (const failure of failures) process.stderr.write(`\n✖ ${failure.id}\n${failure.reason}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
