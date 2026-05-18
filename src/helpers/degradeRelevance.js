import fs from "fs/promises";
import { KEEP_ARTIFACT_ALIVE } from "../config.js";
import { LLM_call_turn } from "./startup.js";

const RELEVANCE_FILE = "./workspace/artifact-relevance.json";

export async function degradeRelevance() {
  const raw = await fs.readFile(RELEVANCE_FILE, "utf-8");
  const table = JSON.parse(raw);

  let changed = false;
  for (const entry of table) {
    if (entry.relevance === "MID") {
      const age = LLM_call_turn - entry.update_turn;
      if (age > KEEP_ARTIFACT_ALIVE) {
        entry.relevance = "LOW";
        entry.update_turn = LLM_call_turn;
        changed = true;
      }
    }
  }

  if (changed) {
    await fs.writeFile(RELEVANCE_FILE, JSON.stringify(table, null, 2), "utf-8");
  }
}
