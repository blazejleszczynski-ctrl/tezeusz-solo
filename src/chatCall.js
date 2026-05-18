import {
  OPENROUTER_API_KEY,
  OPENROUTER_ENDPOINT,
  OPENROUTER_APP_NAME,
  MODEL_TEZEUSZ,
  MAX_TOKENS_OUTPUT,
  BACKOFF_SECONDS,
  MAX_LLM_RETRIES,
} from "./config.js";
import { addTokens } from "./helpers/tokenCount.js";
import { logWarn } from "./helpers/logger.js";

const TRANSIENT_STATUSES = [429, 500, 502, 503, 504];

function isAnthropic(model) {
  return model.includes("claude") || model.startsWith("anthropic/");
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function chatCall({ messages, tools }) {
  const body = {
    model: MODEL_TEZEUSZ,
    messages,
    max_tokens: MAX_TOKENS_OUTPUT,
  };

  if (!isAnthropic(MODEL_TEZEUSZ)) {
    body.response_format = { type: "json_object" };
  }

  if (tools?.length) body.tools = tools;

  for (let attempt = 1; attempt <= MAX_LLM_RETRIES; attempt++) {
    let res;
    try {
      res = await fetch(OPENROUTER_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OPENROUTER_API_KEY}`,
          "Content-Type": "application/json",
          "X-Title": OPENROUTER_APP_NAME,
        },
        body: JSON.stringify(body),
      });
    } catch (networkErr) {
      if (attempt >= MAX_LLM_RETRIES) throw Object.assign(networkErr, { code: "TRANSIENT_NETWORK" });
      const delay = BACKOFF_SECONDS * 2 ** (attempt - 1) * 1000;
      logWarn("chatCall", `Network error, retry ${attempt}/${MAX_LLM_RETRIES} in ${delay / 1000}s`);
      await sleep(delay);
      continue;
    }

    if (res.ok) {
      const data = await res.json();
      const usage = data.usage ?? {};
      addTokens({
        input: usage.prompt_tokens ?? 0,
        output: usage.completion_tokens ?? 0,
        cached: usage.prompt_tokens_details?.cached_tokens ?? 0,
      });
      return data;
    }

    const status = res.status;
    const text = await res.text();

    if (status === 401 || status === 403 || status === 400) {
      throw Object.assign(new Error(`FATAL LLM error ${status}: ${text}`), { code: "FATAL_LLM", status });
    }

    if (TRANSIENT_STATUSES.includes(status)) {
      if (attempt >= MAX_LLM_RETRIES) {
        throw Object.assign(new Error(`TRANSIENT LLM error ${status}: ${text}`), {
          code: "TRANSIENT_LLM",
          status,
        });
      }
      const delay = BACKOFF_SECONDS * 2 ** (attempt - 1) * 1000;
      logWarn("chatCall", `HTTP ${status}, retry ${attempt}/${MAX_LLM_RETRIES} in ${delay / 1000}s`);
      await sleep(delay);
      continue;
    }

    throw Object.assign(new Error(`Unexpected LLM error ${status}: ${text}`), { code: "FATAL_LLM", status });
  }
}
