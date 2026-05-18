import { config } from "dotenv";
config();

function getString(key, defaultValue) {
  const val = process.env[key];
  if (val !== undefined && val !== "") return val;
  if (defaultValue !== undefined) return defaultValue;
  throw new Error(`Missing required env var: ${key}`);
}

function getInt(key, defaultValue) {
  const val = process.env[key];
  if (val !== undefined && val !== "") {
    const n = parseInt(val, 10);
    if (!isNaN(n)) return n;
  }
  if (defaultValue !== undefined) return defaultValue;
  throw new Error(`Missing required env var: ${key}`);
}

function getBool(key, defaultValue) {
  const val = process.env[key];
  if (val !== undefined && val !== "") return val.toLowerCase() === "true";
  if (defaultValue !== undefined) return defaultValue;
  throw new Error(`Missing required env var: ${key}`);
}

export const HUB_API_KEY = getString("HUB_API_KEY");
export const HUB_ENDPOINT = getString("HUB_ENDPOINT", "https://hub.ag3nts.org/verify");
export const MISSION_NAME = getString("MISSION_NAME", "Tezeusz mission");

export const OPENROUTER_APP_NAME = getString("OPENROUTER_APP_NAME", "Tezeusz");
export const OPENROUTER_API_KEY = getString("OPENROUTER_API_KEY");
export const OPENROUTER_ENDPOINT = getString(
  "OPENROUTER_ENDPOINT",
  "https://openrouter.ai/api/v1/chat/completions"
);

export const MODEL_TEZEUSZ = getString("MODEL_TEZEUSZ", "openai/gpt-4o-mini");

export const GROQ_API_KEY = getString("GROQ_API_KEY");
export const GROQ_TRANSCRIPTION_ENDPOINT = getString(
  "GROQ_TRANSCRIPTION_ENDPOINT",
  "https://api.groq.com/openai/v1/audio/transcriptions"
);
export const GROQ_TRANSCRIPTION_MODEL = getString("GROQ_TRANSCRIPTION_MODEL", "whisper-large-v3");

export const MAX_TOKENS_OUTPUT = getInt("MAX_TOKENS_OUTPUT", 2000);
export const MAX_STEPS_PER_SESSION = getInt("MAX_STEPS_PER_SESSION", 25);
export const BACKOFF_SECONDS = getInt("BACKOFF_SECONDS", 5);
export const MAX_LLM_RETRIES = getInt("MAX_LLM_RETRIES", 3);
export const RESUME_SESSION = getBool("RESUME_SESSION", false);
export const LOOP_DEFINITION = getInt("LOOP_DEFINITION", 5);
export const CONTEXT_CLEANER_WORKING = getBool("CONTEXT_CLEANER_WORKING", false);
export const KEEP_ARTIFACT_ALIVE = getInt("KEEP_ARTIFACT_ALIVE", 5);
export const MAX_TOOL_CALLS_PER_TURN = getInt("MAX_TOOL_CALLS_PER_TURN", 10);

export const MAX_TOOL_RESULT_CHARS = getInt("MAX_TOOL_RESULT_CHARS", 20000);
export const MAX_ARTIFACT_FIELD_CHARS = getInt("MAX_ARTIFACT_FIELD_CHARS", 10000);

export const LOG_CURRENT_DIR = "./workspace/logs";

// Async — nowe w BL-17
export const POLL_TIMEOUT_MS = getInt("POLL_TIMEOUT_MS", 30000);
export const POLL_INTERVAL_MS = getInt("POLL_INTERVAL_MS", 500);
export const MAX_PARALLEL_CALLS = getInt("MAX_PARALLEL_CALLS", 10);
export const MAX_PARALLEL_RESULT_CHARS = getInt("MAX_PARALLEL_RESULT_CHARS", 3000);

// Kontrola rozmiaru kontekstu
export const MAX_LAST_TURN_ARTIFACT_CHARS = getInt("MAX_LAST_TURN_ARTIFACT_CHARS", 2000);
export const TOOL_CALL_WINDOW = getInt("TOOL_CALL_WINDOW", 8);
