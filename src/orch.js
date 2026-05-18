import fs from "fs/promises";
import { readFileSync } from "fs";
import { chatCall } from "./chatCall.js";
import { buildPrompt } from "./promptBuilder.js";
import { validateSchema } from "./helpers/validateSchema.js";
import { processResponse } from "./helpers/helpers.js";
import { appendArtifact, filterByRelevance, getLastTurnArtifacts } from "./helpers/artifacts.js";
import { degradeRelevance } from "./helpers/degradeRelevance.js";
import { contextCleaner } from "./helpers/contextCleaner.js";
import { toolDefinitions, toolHandlers } from "./tools/toolIndex.js";
import {
  incrementLLMTurn,
  incrementToolTurn,
  incrementNoProgress,
  resetNoProgress,
  LLM_call_turn,
  consecutiveNoProgress,
} from "./helpers/startup.js";
import {
  MAX_STEPS_PER_SESSION,
  LOOP_DEFINITION,
  BACKOFF_SECONDS,
  MAX_LLM_RETRIES,
  MAX_TOOL_CALLS_PER_TURN,
  MAX_TOOL_RESULT_CHARS,
  TOOL_CALL_WINDOW,
} from "./config.js";
import { logInfo, logWarn, logError, logTurn, logTool, logFile } from "./helpers/logger.js";

const PLAN_FILE = "./workspace/mission-plan.json";
const RELEVANCE_FILE = "./workspace/artifact-relevance.json";
const SUMMARY_FILE = "./workspace/artifact-summary.json";
const SYSTEM_PROMPT_FILE = "./prompts/systemPrompt.md";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function loadSystemPrompt() {
  try {
    return readFileSync(SYSTEM_PROMPT_FILE, "utf-8");
  } catch {
    return "You are Tezeusz Solo, a mission-focused AI agent. Always respond with valid JSON matching the required schema.";
  }
}

async function readJson(filepath) {
  const raw = await fs.readFile(filepath, "utf-8");
  return JSON.parse(raw);
}

function extractToolCall(response) {
  const choice = response?.choices?.[0];
  if (!choice) return null;
  if (choice.finish_reason === "tool_calls" && choice.message?.tool_calls?.length) {
    return choice.message;
  }
  return null;
}

function extractContent(response) {
  const content = response?.choices?.[0]?.message?.content;
  if (Array.isArray(content)) {
    return content.filter((b) => b.type === "text").map((b) => b.text).join("");
  }
  return content ?? "";
}

async function executeTool(toolCall, currentTurn) {
  const name = toolCall.function.name;
  let args;
  try {
    args = JSON.parse(toolCall.function.arguments);
  } catch {
    return { error: "Failed to parse tool arguments" };
  }

  const handler = toolHandlers[name];
  if (!handler) return { error: `Unknown tool: ${name}` };

  logTool(name, args);

  for (let attempt = 1; attempt <= MAX_LLM_RETRIES; attempt++) {
    try {
      const result = await handler(args, currentTurn);
      return result;
    } catch (err) {
      if (err.code === "FATAL_AUTH" || err.code === "FATAL_LLM") throw err;
      if (err.retryable && attempt < MAX_LLM_RETRIES) {
        const delay = BACKOFF_SECONDS * 2 ** (attempt - 1) * 1000;
        logWarn(name, `TRANSIENT error, retry ${attempt}/${MAX_LLM_RETRIES} in ${delay / 1000}s`);
        await sleep(delay);
        continue;
      }
      throw err;
    }
  }
}

export async function run(task) {
  const systemPrompt = loadSystemPrompt();
  let lastTurnArtifacts = [];

  while (true) {
    const currentTurn = LLM_call_turn + 1;
    logTurn(currentTurn, "Starting turn");

    // PRZYGOTOWANIE TURY
    await degradeRelevance();
    await contextCleaner();

    const plan = await readJson(PLAN_FILE);
    const relevanceTable = (await readJson(RELEVANCE_FILE)).filter(r => r.relevance !== "LOW");
    const summaryTable = await readJson(SUMMARY_FILE);

    const highArtifacts = await filterByRelevance("HIGH");
    const midArtifactIds = new Set(
      relevanceTable.filter((r) => r.relevance === "MID").map((r) => r.artifactId)
    );
    const midSummaries = summaryTable.filter((s) => midArtifactIds.has(s.artifactId));

    // BUDOWANIE PROMPTU
    let messages = buildPrompt({
      systemPrompt,
      task,
      plan,
      relevanceTable,
      midSummaries,
      highArtifacts,
      lastTurnArtifacts,
    });

    // PĘTLA TOOL CALL W OBRĘBIE TURY
    let schemaResponse = null;
    let validationRetries = 0;
    let toolCallsThisTurn = 0;
    const baseMessageCount = messages.length;

    while (true) {
      const toolsForCall = toolCallsThisTurn >= MAX_TOOL_CALLS_PER_TURN ? [] : toolDefinitions;
      if (toolCallsThisTurn >= MAX_TOOL_CALLS_PER_TURN) {
        logWarn("orch", `Tool call limit (${MAX_TOOL_CALLS_PER_TURN}) reached — forcing JSON response`);
        messages.push({
          role: "user",
          content: `You have reached the tool call limit for this turn (${MAX_TOOL_CALLS_PER_TURN} calls). ` +
            `No more tools are available. Respond now with the JSON schema: ` +
            `set new_artifacts_relevance for every artifact created this turn (HIGH/MID/LOW per the relevance rules), ` +
            `update plan_status_updates and new_plan_steps, and summarize your findings in artifact_summary.`,
        });
      }

      let response;
      for (let attempt = 1; attempt <= MAX_LLM_RETRIES; attempt++) {
        try {
          response = await chatCall({ messages, tools: toolsForCall });
          break;
        } catch (err) {
          if (err.code?.startsWith("FATAL")) {
            logError("chatCall FATAL", err.message);
            return "error";
          }
          if (attempt >= MAX_LLM_RETRIES) {
            logError("chatCall exhausted retries", err.message);
            return "error";
          }
          const delay = BACKOFF_SECONDS * 2 ** (attempt - 1) * 1000;
          logWarn("chatCall", `TRANSIENT retry ${attempt} in ${delay / 1000}s`);
          await sleep(delay);
        }
      }

      incrementLLMTurn();
      logFile({ event: "llm_call", turn: currentTurn, llm_call_turn: LLM_call_turn });

      const toolCallMsg = toolsForCall.length > 0 ? extractToolCall(response) : null;

      if (toolCallMsg) {
        messages.push({ role: "assistant", content: toolCallMsg.content ?? null, tool_calls: toolCallMsg.tool_calls ?? [] });

        for (const tc of toolCallMsg.tool_calls) {
          let result;
          try {
            result = await executeTool(tc, currentTurn);
          } catch (err) {
            if (err.code?.startsWith("FATAL")) {
              logError("tool FATAL", err.message);
              return "error";
            }
            result = { error: err.message };
          }

          toolCallsThisTurn++;
          incrementToolTurn();
          const resultStr = JSON.stringify(result);
          let toolContent = resultStr;
          if (resultStr.length > MAX_TOOL_RESULT_CHARS) {
            logWarn("orch", `Tool result too large (${resultStr.length} chars > ${MAX_TOOL_RESULT_CHARS}) — truncated before sending to LLM`);
            toolContent = JSON.stringify({
              truncated: true,
              originalSize: resultStr.length,
              hint: "Payload exceeded MAX_TOOL_RESULT_CHARS. Full data saved in artifact on disk.",
              preview: resultStr.slice(0, 500),
            });
          }
          messages.push({ role: "tool", tool_call_id: tc.id, content: toolContent });
          logFile({ event: "tool_call", tool: tc.function.name, turn: currentTurn });

          // Sliding window: usuwa najstarszą parę (assistant+tool) gdy historia w-turn jest za długa
          if (messages.length - baseMessageCount > TOOL_CALL_WINDOW * 2) {
            messages.splice(baseMessageCount, 2);
          }
        }
        continue;
      }

      // LLM zwróciło odpowiedź JSON (nie tool call)
      const raw = extractContent(response).replace(/^```(?:json)?\s*/m, "").replace(/```\s*$/m, "").trim();
      const validation = validateSchema(raw);

      if (!validation.valid) {
        validationRetries++;
        if (validationRetries > 2) {
          logError("validateSchema", `Failed after 2 retries: ${validation.message}`);
          return "error";
        }
        logWarn("validateSchema", `Retry ${validationRetries}: ${validation.message}`);
        messages.push({
          role: "user",
          content:
            `Twoja odpowiedź nie pasuje do schematu.\nBłąd: ${validation.message}\n` +
            `Otrzymałem: ${raw}\n` +
            `Odpowiedz ponownie poprawnym JSON.`,
        });
        continue;
      }

      schemaResponse = validation.parsed;
      break;
    }

    // PRZETWARZANIE ODPOWIEDZI
    messages = [];
    await processResponse(schemaResponse, currentTurn);

    // lastTurnArtifacts: pełna lista z tej tury, bez artefaktów oznaczonych LOW
    const allLastTurn = await getLastTurnArtifacts(currentTurn);
    const updatedRelevance = await readJson(RELEVANCE_FILE);
    const excludedIds = new Set(
      updatedRelevance
        .filter(r => r.relevance === "LOW" || r.relevance === "HIGH")
        .map(r => r.artifactId)
    );
    lastTurnArtifacts = allLastTurn.filter(a => !excludedIds.has(a.artifactId));

    logTurn(currentTurn, "Turn complete", {
      is_progress: schemaResponse.is_progress,
      mission_completed: schemaResponse.mission_completed,
    });
    logFile({ event: "turn_complete", turn: currentTurn, is_progress: schemaResponse.is_progress });

    // GUARDRAILS
    if (schemaResponse.is_progress) {
      resetNoProgress();
    } else {
      incrementNoProgress();
    }

    if (schemaResponse.mission_completed) {
      logInfo("orch", "Mission completed!");
      return "completed";
    }

    if (LLM_call_turn >= MAX_STEPS_PER_SESSION) {
      logWarn("orch", `Max steps reached (${LLM_call_turn}/${MAX_STEPS_PER_SESSION})`);
      return "max_steps_reached";
    }

    if (consecutiveNoProgress >= LOOP_DEFINITION) {
      logWarn("orch", `Loop detected: ${consecutiveNoProgress} consecutive no-progress turns`);
      return "looped";
    }
  }
}
