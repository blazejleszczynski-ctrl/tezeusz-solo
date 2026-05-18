import { MODEL_TEZEUSZ, MISSION_NAME } from "../config.js";

export function hello(task) {
  const separator = "=".repeat(75);
  const taskPreview = task
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join("\n    ");

  console.log(`
${separator}
    Agent Tezeusz Solo v2.0a
    zarządzany przez \`${MODEL_TEZEUSZ}\`

    Rozpoczynam realizację misji: \`${MISSION_NAME}\`

    ${taskPreview || "(brak treści zadania)"}
${separator}
`);
}
