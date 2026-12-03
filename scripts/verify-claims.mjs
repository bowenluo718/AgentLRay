#!/usr/bin/env node
// claims.json 的复算门禁（批次四 H-1）。
//
// 读取 claims.json，逐条执行 check.cmd，并按 check.expect（equals / contains）比对
// stdout。任一失败 → exit 1。
//
// 选项：
//   --skip <id,id>      跳过已在其它 job 跑过的条目（如 test-count 已在 test job 跑过）
//   --only <id,id>      只跑指定条目
//   --stdout-file <f>   从文件读取命令输出（用于 test-count：npm test 的输出已在 job 里）
//   --list              列出可运行条目 id
//
// 子进程使用临时 HOME（AGENTLRAY_HOME / AGENTLRAY_PLATFORMS_DIR 同指该目录）：
// claims 只描述随仓库分发的 package + project 平台，本机 settings 的 disabled 列表
// 与 ~/.agentlray/platforms 下的用户适配器不应影响复算结果（CI 与本地同口径）。
// 不能设 AGENTLRAY_NO_PLUGINS=1——那会连 project 平台（dsh/gemini/hermes）一起跳过。
//
// 用法：
//   node scripts/verify-claims.mjs
//   node scripts/verify-claims.mjs --skip test-count
//   node scripts/verify-claims.mjs --only test-count --stdout-file /tmp/npm-test.log
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

/** 只保留 TAP 汇总行（`# tests N` / `ℹ pass N` 等），避免把整份日志塞进比对。 */
export function extractTapSummary(text) {
  return String(text)
    .split('\n')
    .filter((line) => /^[#ℹ]\s+(tests|pass|fail)\b/.test(line.trim()))
    .join('\n');
}

export function parseArgs(argv) {
  const out = { skip: new Set(), only: null, list: false, stdoutFile: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--list') out.list = true;
    else if (argv[i] === '--skip' && argv[i + 1]) out.skip = new Set(argv[++i].split(',').filter(Boolean));
    else if (argv[i] === '--only' && argv[i + 1]) out.only = new Set(argv[++i].split(',').filter(Boolean));
    else if (argv[i] === '--stdout-file' && argv[i + 1]) out.stdoutFile = argv[++i];
  }
  return out;
}

function run(args, tempHome) {
  const claims = JSON.parse(readFileSync(path.join(ROOT, 'claims.json'), 'utf8')).claims;
  let runnable = claims.filter((claim) => claim.check && claim.check.cmd);
  if (args.only) runnable = runnable.filter((claim) => args.only.has(claim.id));
  if (args.list) {
    for (const claim of runnable) process.stdout.write(`${claim.id}\n`);
    return;
  }
  if (!runnable.length) {
    process.stderr.write('没有匹配的 claim（检查 --only 的 id）\n');
    process.exitCode = 1;
    return;
  }
  const providedStdout = args.stdoutFile ? readFileSync(args.stdoutFile, 'utf8') : null;
  const isolatedEnv = {
    ...process.env,
    HOME: tempHome,
    AGENTLRAY_HOME: tempHome,
    AGENTLRAY_PLATFORMS_DIR: path.join(tempHome, '.agentlray', 'platforms'),
    AGENTLRAY_PROJECT_PLATFORMS_DIR: path.join(ROOT, 'platforms'),
    AGENTLRAY_NO_PLUGINS: '',
    // 清掉宿主平台目录变量，避免 default-dirs 收据读到真实目录。
    OPENCLAW_DIR: '',
    CODEX_DIR: '',
    CLAUDE_CODE_DIR: '',
    OMP_DIR: '',
    HERMES_DIR: '',
    DSH_DIR: '',
    DSH_HOME: '',
    GEMINI_DIR: '',
  };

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
    if (providedStdout !== null) {
      // 输出由调用方提供（如 test job 里已跑过 npm test）。
      stdout = providedStdout;
    } else {
      try {
        stdout = execSync(claim.check.cmd, {
          cwd: ROOT,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: (claim.check.timeout ?? 120) * 1000,
          shell: true,
          env: isolatedEnv,
        });
      } catch (err) {
        error = `命令失败（exit=${err.status ?? '?'}）：${String(err.stderr || err.message)
          .trim()
          .slice(0, 2000)}`;
      }
    }
    const text = providedStdout !== null ? extractTapSummary(stdout) : stdout;
    const mismatch = error ?? matchExpectation(text, claim.check.expect);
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

function main() {
  const args = parseArgs(process.argv.slice(2));
  const tempHome = mkdtempSync(path.join(tmpdir(), 'agentlray-claims-home-'));
  try {
    run(args, tempHome);
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
