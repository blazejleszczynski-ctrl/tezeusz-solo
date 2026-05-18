import fs from "fs/promises";

const ARTIFACT_FILE = "./workspace/mission-artifact.json";
const RELEVANCE_FILE = "./workspace/artifact-relevance.json";

async function readJson(filepath) {
  const raw = await fs.readFile(filepath, "utf-8");
  return JSON.parse(raw);
}

async function writeJson(filepath, data) {
  await fs.writeFile(filepath, JSON.stringify(data, null, 2), "utf-8");
}

export async function readArtifacts() {
  return readJson(ARTIFACT_FILE);
}

export async function appendArtifact(artifact) {
  const artifacts = await readArtifacts();
  const artifactId = `art-${artifacts.length + 1}`;

  const { relevance, ...artifactWithoutRelevance } = artifact;
  const full = { artifactId, ...artifactWithoutRelevance };
  artifacts.push(full);
  await writeJson(ARTIFACT_FILE, artifacts);

  const relevanceTable = await readJson(RELEVANCE_FILE);
  relevanceTable.push({
    artifactId,
    relevance: relevance ?? "MID",
    update_turn: artifact.created_turn ?? 0,
  });
  await writeJson(RELEVANCE_FILE, relevanceTable);

  return artifactId;
}

export async function filterByRelevance(relevance) {
  const artifacts = await readArtifacts();
  const relevanceTable = await readJson(RELEVANCE_FILE);
  const relevanceMap = Object.fromEntries(
    relevanceTable.map((r) => [r.artifactId, r.relevance])
  );
  return artifacts.filter((a) => relevanceMap[a.artifactId] === relevance);
}

export async function getLastTurnArtifacts(turn) {
  const artifacts = await readArtifacts();
  return artifacts.filter((a) => a.created_turn === turn);
}
