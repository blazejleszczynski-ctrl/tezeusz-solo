import fs from "fs/promises";
import path from "path";
import { RESUME_SESSION } from "../config.js";
import { logInfo, logWarn } from "./logger.js";

const WORKSPACE = "./workspace";

export let LLM_call_turn = 0;
export let tool_call_turn = 0;
export let consecutiveNoProgress = 0;

export function incrementLLMTurn() { LLM_call_turn++; }
export function incrementToolTurn() { tool_call_turn++; }
export function incrementNoProgress() { consecutiveNoProgress++; }
export function resetNoProgress() { consecutiveNoProgress = 0; }

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

async function getArchiveIndex() {
  const archDir = path.join(WORKSPACE, "arch");
  if (!(await exists(archDir))) return 1;
  const entries = await fs.readdir(archDir);
  const nums = entries.map(Number).filter((n) => !isNaN(n));
  return nums.length > 0 ? Math.max(...nums) + 1 : 1;
}

async function archiveWorkspace() {
  const entries = await fs.readdir(WORKSPACE);
  const toArchive = entries.filter((e) => e !== "arch");
  if (toArchive.length === 0) return;

  const idx = await getArchiveIndex();
  const dest = path.join(WORKSPACE, "arch", String(idx));
  await fs.mkdir(dest, { recursive: true });

  for (const entry of toArchive) {
    await fs.rename(path.join(WORKSPACE, entry), path.join(dest, entry));
  }
  logInfo("startup", `Archived previous workspace → arch/${idx}`);
}

async function ensureFile(filepath, defaultContent) {
  if (!(await exists(filepath))) {
    await fs.writeFile(filepath, defaultContent, "utf-8");
  }
}

export async function startupProcedure() {
  await fs.mkdir(WORKSPACE, { recursive: true });
  await fs.mkdir(path.join(WORKSPACE, "arch"), { recursive: true });

  if (!RESUME_SESSION) {
    await archiveWorkspace();
  } else {
    logWarn("startup", "RESUME_SESSION=true — workspace untouched");
  }

  await ensureFile(path.join(WORKSPACE, "mission-plan.json"), "{}");
  await ensureFile(path.join(WORKSPACE, "mission-artifact.json"), "[]");
  await ensureFile(path.join(WORKSPACE, "artifact-relevance.json"), "[]");
  await ensureFile(path.join(WORKSPACE, "artifact-summary.json"), "[]");
  await fs.mkdir(path.join(WORKSPACE, "logs"), { recursive: true });

  if (RESUME_SESSION) {
    try {
      const raw = await fs.readFile(path.join(WORKSPACE, "mission-artifact.json"), "utf-8");
      const artifacts = JSON.parse(raw);
      const maxTurn = artifacts.reduce((m, a) => Math.max(m, a.created_turn ?? 0, a.update_turn ?? 0), 0);
      if (maxTurn > 0) {
        LLM_call_turn = maxTurn;
        logInfo("startup", `Resumed from turn ${maxTurn} — LLM_call_turn set to ${maxTurn}`);
      }
    } catch { /* fresh file, nothing to restore */ }
  }

  logInfo("startup", "Workspace ready");
}

export async function getPlanMandate() {
  try {
    const raw = await fs.readFile(path.join(WORKSPACE, "mission-plan.json"), "utf-8");
    const plan = JSON.parse(raw);
    const isEmpty = !plan.steps || plan.steps.length === 0;
    if (!isEmpty) return "";
    return (
      "\n\n[SYSTEM MANDATE] Your mission plan is empty. " +
      "Your VERY FIRST tool call MUST be `plan_mission`. " +
      "Document: goal, ordered steps with dependencies, which steps can run in parallel. " +
      "Do NOT call hub_call, parallel_hub_calls, http_call, or any other tool before plan_mission.\n\n"
    );
  } catch {
    return "";
  }
}
