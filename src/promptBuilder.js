import { MODEL_TEZEUSZ, MAX_ARTIFACT_FIELD_CHARS, MAX_LAST_TURN_ARTIFACT_CHARS } from "./config.js";

// Ogranicza rozmiar całego payloadu artefaktu — inaczej niż truncateLargeFields (która działa
// na poziomie pól string), ta funkcja sprawdza łączny rozmiar payload i podmienia go na preview.
function capArtifact(artifact, maxChars) {
  const payloadStr = JSON.stringify(artifact.payload);
  if (!artifact.payload || payloadStr.length <= maxChars) return artifact;
  return {
    ...artifact,
    payload: {
      _capped: true,
      _originalBytes: payloadStr.length,
      _preview: payloadStr.slice(0, 500),
      _note: "Payload capped — promote to HIGH to inject full content next turn",
    },
  };
}

function truncateLargeFields(value, maxChars = MAX_ARTIFACT_FIELD_CHARS) {
  if (typeof value === "string") {
    return value.length > maxChars
      ? value.slice(0, maxChars) + `…[TRUNCATED ${value.length - maxChars} chars]`
      : value;
  }
  if (Array.isArray(value)) return value.map((v) => truncateLargeFields(v, maxChars));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, truncateLargeFields(v, maxChars)])
    );
  }
  return value;
}

function isAnthropic(model) {
  return model.includes("claude") || model.startsWith("anthropic/");
}

function cached(text, model) {
  if (!isAnthropic(model)) return text;
  return [{ type: "text", text, cache_control: { type: "ephemeral" } }];
}

export function buildPrompt({
  systemPrompt,
  task,
  plan,
  relevanceTable,
  midSummaries,
  highArtifacts,
  lastTurnArtifacts,
  model = MODEL_TEZEUSZ,
}) {
  const messages = [
    { role: "system", content: cached(systemPrompt, model) },
    { role: "user",   content: cached(`<task>\n${task}\n</task>`, model) },
  ];

  const isResume = (plan && Object.keys(plan).length > 0) || highArtifacts?.length > 0;

  if (isResume) {
    messages.push({
      role: "user",
      content: `<session_context>RESUMED SESSION — workspace from a previous run is preserved. ` +
        `Review the plan and artifacts below to understand what was already completed. ` +
        `Before continuing with pending steps, verify current server state to confirm what was actually applied. ` +
        `Do NOT recreate the plan — update and continue it.</session_context>`,
    });
  }

  if (plan && Object.keys(plan).length > 0) {
    messages.push({
      role: "user",
      content: `<plan>\n${JSON.stringify(plan, null, 2)}\n</plan>`,
    });
  }

  if (relevanceTable?.length) {
    messages.push({
      role: "user",
      content: `<artifact_relevance>\n${JSON.stringify(relevanceTable)}\n</artifact_relevance>`,
    });
  }

  if (midSummaries?.length) {
    messages.push({
      role: "user",
      content: `<artifact_summaries>\n${JSON.stringify(midSummaries)}\n</artifact_summaries>`,
    });
  }

  if (highArtifacts?.length) {
    messages.push({
      role: "user",
      content: `<artifacts_high>\n${JSON.stringify(truncateLargeFields(highArtifacts))}\n</artifacts_high>`,
    });
  }

  if (lastTurnArtifacts?.length) {
    const capped = lastTurnArtifacts.map(a => capArtifact(a, MAX_LAST_TURN_ARTIFACT_CHARS));
    messages.push({
      role: "user",
      content: `<last_turn_artifacts>\n${JSON.stringify(truncateLargeFields(capped))}\n</last_turn_artifacts>`,
    });
  }

  return messages;
}
