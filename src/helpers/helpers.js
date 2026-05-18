import fs from "fs/promises";
import { appendArtifact, getLastTurnArtifacts } from "./artifacts.js";

const PLAN_FILE = "./workspace/mission-plan.json";
const RELEVANCE_FILE = "./workspace/artifact-relevance.json";
const SUMMARY_FILE = "./workspace/artifact-summary.json";

async function readJson(filepath) {
  const raw = await fs.readFile(filepath, "utf-8");
  return JSON.parse(raw);
}

async function writeJson(filepath, data) {
  await fs.writeFile(filepath, JSON.stringify(data, null, 2), "utf-8");
}

export async function saveLlmNote(note, turn) {
  if (!note) return;
  const title = note.trim().slice(0, 60) || "agent note";
  await appendArtifact({
    type: "llm_note",
    title,
    content: note,
    payload: null,
    errorMessage: null,
    relevance: "MID",
    created_turn: turn,
    update_turn: turn,
  });
}

export async function updatePlan(statusUpdates, newSteps) {
  const plan = await readJson(PLAN_FILE);

  if (statusUpdates?.length && plan.steps) {
    const statusMap = Object.fromEntries(statusUpdates.map((u) => [u.stepId, u.status]));
    for (const step of plan.steps) {
      if (statusMap[step.id]) step.status = statusMap[step.id];
    }
  }

  if (newSteps?.length) {
    if (!plan.steps) plan.steps = [];
    plan.steps.push(...newSteps);
  }

  await writeJson(PLAN_FILE, plan);
}

export async function updateRelevance(newArtifactsRelevance, updateRelevanceArr, turn = 0) {
  const table = await readJson(RELEVANCE_FILE);
  const map = Object.fromEntries(table.map((r, i) => [r.artifactId, i]));

  const applyUpdates = (updates) => {
    for (const { artifactId, relevance } of updates ?? []) {
      if (artifactId in map) {
        table[map[artifactId]].relevance = relevance;
        table[map[artifactId]].update_turn = turn;
      } else {
        table.push({ artifactId, relevance, update_turn: turn });
        map[artifactId] = table.length - 1;
      }
    }
  };

  applyUpdates(newArtifactsRelevance);
  applyUpdates(updateRelevanceArr);

  await writeJson(RELEVANCE_FILE, table);
}

export async function saveSummary(summary, turn) {
  if (!summary) return;
  const artifacts = await getLastTurnArtifacts(turn);
  if (artifacts.length === 0) return;

  const target = artifacts[artifacts.length - 1];
  const summaryTable = await readJson(SUMMARY_FILE);
  const existing = summaryTable.findIndex((s) => s.artifactId === target.artifactId);

  if (existing >= 0) {
    summaryTable[existing].artifact_summary = summary;
  } else {
    summaryTable.push({ artifactId: target.artifactId, artifact_summary: summary });
  }

  await writeJson(SUMMARY_FILE, summaryTable);
}

export async function processResponse(response, currentTurn) {
  await saveLlmNote(response.llm_note, currentTurn);
  await updatePlan(response.plan_status_updates, response.new_plan_steps);
  await updateRelevance(response.new_artifacts_relevance, response.update_relevance, currentTurn);
  await saveSummary(response.artifact_summary, currentTurn);
}
