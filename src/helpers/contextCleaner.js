import fs from "fs/promises";
import { CONTEXT_CLEANER_WORKING } from "../config.js";
import { logInfo } from "./logger.js";

const ARTIFACT_FILE = "./workspace/mission-artifact.json";
const RELEVANCE_FILE = "./workspace/artifact-relevance.json";

export async function contextCleaner() {
  if (!CONTEXT_CLEANER_WORKING) return;

  const relevanceRaw = await fs.readFile(RELEVANCE_FILE, "utf-8");
  const relevanceTable = JSON.parse(relevanceRaw);

  const lowIds = new Set(
    relevanceTable.filter((r) => r.relevance === "LOW").map((r) => r.artifactId)
  );
  if (lowIds.size === 0) return;

  const artifactsRaw = await fs.readFile(ARTIFACT_FILE, "utf-8");
  const artifacts = JSON.parse(artifactsRaw);

  const filteredArtifacts = artifacts.filter((a) => !lowIds.has(a.artifactId));
  const filteredRelevance = relevanceTable.filter((r) => !lowIds.has(r.artifactId));

  await fs.writeFile(ARTIFACT_FILE, JSON.stringify(filteredArtifacts, null, 2), "utf-8");
  await fs.writeFile(RELEVANCE_FILE, JSON.stringify(filteredRelevance, null, 2), "utf-8");

  logInfo("contextCleaner", `Removed ${lowIds.size} LOW artifact(s)`);
}
