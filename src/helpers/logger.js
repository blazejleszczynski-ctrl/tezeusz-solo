import fs from 'fs/promises';
import path from 'path';
import { LOG_CURRENT_DIR } from '../config.js';

const c = {
  reset:   '\x1b[0m',
  bold:    '\x1b[1m',
  dim:     '\x1b[2m',
  red:     '\x1b[31m',
  green:   '\x1b[32m',
  yellow:  '\x1b[33m',
  cyan:    '\x1b[36m',
  magenta: '\x1b[35m',
  blue:    '\x1b[34m',
  gray:    '\x1b[90m',
};

const RUN_TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function ts() {
  return `${c.gray}${new Date().toTimeString().slice(0, 8)}${c.reset}`;
}

function fmt(data) {
  if (data === undefined || data === '') return '';
  if (data instanceof Error) return data.message;
  if (typeof data === 'object') return JSON.stringify(data);
  return String(data);
}

// ── Console ──────────────────────────────────────────────────────────────────

export function logInfo(label, data = '') {
  const d = fmt(data);
  console.log(`${ts()} ${c.cyan}${c.bold}▶ ${label}${c.reset}${d ? ` ${c.dim}${d}${c.reset}` : ''}`);
}

export function logWarn(label, data = '') {
  const d = fmt(data);
  console.log(`${ts()} ${c.yellow}${c.bold}⚠ ${label}${c.reset}${d ? ` ${c.dim}${d}${c.reset}` : ''}`);
}

export function logError(label, data = '') {
  const d = fmt(data);
  console.error(`${ts()} ${c.red}${c.bold}✗ ${label}${c.reset}${d ? ` ${d}` : ''}`);
}

export function logSuccess(label, data = '') {
  const d = fmt(data);
  console.log(`${ts()} ${c.green}${c.bold}✓ ${label}${c.reset}${d ? ` ${c.dim}${d}${c.reset}` : ''}`);
}

export function logTurn(llmTurn, label, data = '') {
  const d = fmt(data);
  console.log(`${ts()} ${c.magenta}${c.bold}[turn:${llmTurn}]${c.reset} ${c.bold}${label}${c.reset}${d ? ` ${c.dim}${d}${c.reset}` : ''}`);
}

export function logTool(toolName, data = '') {
  const d = fmt(data);
  console.log(`${ts()} ${c.blue}${c.bold}⚙ ${toolName}${c.reset}${d ? ` ${c.dim}${d}${c.reset}` : ''}`);
}

// ── File ─────────────────────────────────────────────────────────────────────

export async function logFile(data) {
  try {
    const filename = path.join(LOG_CURRENT_DIR, `run-${RUN_TS}.log`);
    const entry = JSON.stringify({ ts: new Date().toISOString(), ...data }) + '\n';
    await fs.appendFile(filename, entry);
  } catch {
    // Logging must never crash the application.
  }
}

// ── Async operations ──────────────────────────────────────────────────────────

export function logParallelStart(toolName, count) {
  console.log(`${ts()} ${c.cyan}[PARALLEL] ${toolName}: starting ${count} calls...${c.reset}`);
  logFile({ event: "parallel_start", tool: toolName, count });
}

export function logParallelResult(index, statusCode, elapsedMs) {
  const ok = statusCode >= 200 && statusCode < 300;
  const mark = ok ? `${c.green}✓${c.reset}` : `${c.red}✗${c.reset}`;
  console.log(`${ts()} ${c.cyan}[PARALLEL]   [${index}] ${mark} ${statusCode} (${elapsedMs}ms)${c.reset}`);
  logFile({ event: "parallel_result", index, statusCode, elapsed_ms: elapsedMs });
}

export function logParallelDone(total, successCount, elapsedMs) {
  console.log(`${ts()} ${c.cyan}[PARALLEL] Done: ${successCount}/${total} ok in ${elapsedMs}ms${c.reset}`);
  logFile({ event: "parallel_done", total, success: successCount, elapsed_ms: elapsedMs });
}

export function logPollRound(round, readyCount, totalCount, elapsedMs) {
  console.log(`${ts()} ${c.cyan}[POLL] Round ${round}: ${readyCount}/${totalCount} ready (${elapsedMs}ms elapsed)${c.reset}`);
  logFile({ event: "poll_round", round, ready: readyCount, total: totalCount, elapsed_ms: elapsedMs });
}

export function logPollDone(readyCount, totalCount, elapsedMs, timedOutCount) {
  const status = timedOutCount === 0
    ? `${c.green}complete${c.reset}`
    : `${c.yellow}${timedOutCount} timed out${c.reset}`;
  console.log(`${ts()} ${c.cyan}[POLL] ${status}${c.cyan}: ${readyCount}/${totalCount} ready in ${elapsedMs}ms${c.reset}`);
  logFile({ event: "poll_done", ready: readyCount, total: totalCount, elapsed_ms: elapsedMs, timed_out: timedOutCount });
}
