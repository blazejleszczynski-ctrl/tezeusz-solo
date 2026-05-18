import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import * as cheerio from "cheerio";
import {
  HUB_API_KEY,
  HUB_ENDPOINT,
  MISSION_NAME,
  POLL_TIMEOUT_MS,
  POLL_INTERVAL_MS,
  MAX_PARALLEL_CALLS,
  MAX_PARALLEL_RESULT_CHARS,
} from "../config.js";
import { appendArtifact } from "../helpers/artifacts.js";
import {
  logParallelStart,
  logParallelResult,
  logParallelDone,
  logPollRound,
  logPollDone,
} from "../helpers/logger.js";

// ── Internal utilities ────────────────────────────────────────────────────────

const sleep = ms => new Promise(r => setTimeout(r, ms));

// interceptAttachment nie jest wywoływana wewnątrz hubFetch — zawsze w sekwencyjnej pętli
// zapisu artefaktów, po Promise.all(). Eliminuje ryzyko kolizji nazw plików (Date.now())
// przy równoległych wywołaniach.
async function interceptAttachment(body) {
  if (!body?.attachment || typeof body.attachment !== "string") return body;

  const mime = body.meta ?? "application/octet-stream";
  const ext = mime.split("/")[1]?.split(";")[0] ?? "bin";
  const filename = `attach-${Date.now()}.b64`;
  const filePath = path.join("./workspace", filename);

  await fs.writeFile(filePath, body.attachment, "utf-8");

  const { attachment, ...rest } = body;
  return {
    ...rest,
    attachment_file: filePath,
    attachment_mime: mime,
    attachment_size_bytes: body.filesize ?? Math.round(body.attachment.length * 0.75),
    attachment_note: "Base64 saved to file — call decode_media with attachment_file path",
  };
}

// Wykonuje pojedyncze żądanie HTTP do huba. Nie zapisuje artefaktów — tylko surowa odpowiedź.
// Rzuca FATAL_AUTH przy 401. Wszystkie inne kody (w tym TRANSIENT) zwracane normalnie.
async function hubFetch(answer, taskOverride) {
  const taskName = taskOverride ?? MISSION_NAME;
  const res = await fetch(HUB_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apikey: HUB_API_KEY, task: taskName, answer }),
  });
  const body = await res.json().catch(async () => ({ raw: await res.text() }));
  if (res.status === 401)
    throw Object.assign(new Error("FATAL_AUTH"), { code: "FATAL_AUTH", statusCode: 401 });
  return { statusCode: res.status, body };
}

// ── Error codes ───────────────────────────────────────────────────────────────

const TRANSIENT_CODES = [429, 500, 502, 503, 504];
const FATAL_CODES = [401];

// ── hub_call ──────────────────────────────────────────────────────────────────

export async function hubCallHandler({ task, answer }, currentTurn) {
  const taskName = task ?? MISSION_NAME;
  const res = await fetch(HUB_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apikey: HUB_API_KEY, task: taskName, answer }),
  });

  const rawBody = await res.json().catch(async () => ({ raw: await res.text() }));

  if (FATAL_CODES.includes(res.status)) {
    throw Object.assign(new Error("FATAL"), { code: "FATAL_AUTH", retryable: false });
  }

  if (TRANSIENT_CODES.includes(res.status)) {
    throw Object.assign(new Error("TRANSIENT"), { code: "TRANSIENT_SERVER", retryable: true });
  }

  const body = await interceptAttachment(rawBody);

  const statusCode = res.status;
  const errorMessage = res.ok ? null : `${statusCode} ${res.statusText}`;

  const artifactId = await appendArtifact({
    type: "tool_response",
    title: `hub_call — ${statusCode}`,
    content: null,
    payload: { statusCode, body },
    errorMessage,
    relevance: "MID",
    created_turn: currentTurn,
    update_turn: currentTurn,
  });

  return { artifactId, statusCode, body };
}

// ── http_call ─────────────────────────────────────────────────────────────────

const cookieJar = new Map();

function buildCookieHeader(url) {
  const { hostname } = new URL(url);
  const jar = cookieJar.get(hostname);
  if (!jar?.size) return null;
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function saveCookies(url, res) {
  const { hostname } = new URL(url);
  const setCookieValues = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")].filter(Boolean);
  if (!setCookieValues.length) return;
  if (!cookieJar.has(hostname)) cookieJar.set(hostname, new Map());
  const jar = cookieJar.get(hostname);
  for (const header of setCookieValues) {
    const pair = header.split(";")[0].trim();
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

async function fetchFollowingRedirects(initialUrl, initialOptions, maxHops = 5) {
  let url = initialUrl;
  let options = { ...initialOptions, redirect: "manual" };

  for (let hop = 0; hop <= maxHops; hop++) {
    const res = await fetch(url, options);
    saveCookies(url, res);

    if (res.status < 300 || res.status >= 400) return res;

    const location = res.headers.get("location");
    if (!location) return res;

    url = new URL(location, url).href;
    const stored = buildCookieHeader(url);
    options = {
      method: "GET",
      headers: stored ? { Cookie: stored } : {},
      redirect: "manual",
    };
  }

  throw Object.assign(new Error("Too many redirects"), { retryable: false });
}

export async function httpCallHandler({ method, url, headers = {}, body }, currentTurn) {
  const mergedHeaders = { "Content-Type": "application/json", ...headers };

  const hasExplicitCookie = "Cookie" in mergedHeaders || "cookie" in mergedHeaders;
  if (!hasExplicitCookie) {
    const stored = buildCookieHeader(url);
    if (stored) mergedHeaders["Cookie"] = stored;
  }

  const contentTypeKey = Object.keys(mergedHeaders).find(k => k.toLowerCase() === "content-type") ?? "Content-Type";
  const resolvedContentType = mergedHeaders[contentTypeKey] ?? "application/json";

  let requestBody;
  const options = { method, headers: mergedHeaders };
  if (body && method !== "GET") {
    if (resolvedContentType.includes("application/x-www-form-urlencoded")) {
      requestBody = new URLSearchParams(body).toString();
    } else {
      requestBody = JSON.stringify(body);
    }
    options.body = requestBody;
  }

  const res = await fetchFollowingRedirects(url, options);

  const statusCode = res.status;
  const responseHeaders = Object.fromEntries(res.headers.entries());

  const contentType = res.headers.get("content-type") ?? "";

  const BINARY_TYPES = ["application/zip", "application/octet-stream", "application/pdf", "image/"];
  if (BINARY_TYPES.some(t => contentType.includes(t))) {
    const errorMessage = `Binary content detected (${contentType}). http_call cannot handle binary files. Use download_binary tool with this URL: ${url} — then extract_zip if it is a ZIP archive.`;
    const artifactId = await appendArtifact({
      type: "tool_response",
      title: `http_call ${method} — binary_rejected`,
      content: null,
      payload: { statusCode, method, url, contentType, error: errorMessage },
      errorMessage,
      relevance: "MID",
      created_turn: currentTurn,
      update_turn: currentTurn,
    });
    return { artifactId, statusCode, error: errorMessage };
  }

  const text = await res.text();
  let responseBody;
  try {
    responseBody = JSON.parse(text);
  } catch {
    if (contentType.includes("text/html")) {
      const $ = cheerio.load(text);

      const links = [];
      $("nav a[href], header a[href]").each((_, el) => {
        const href = $(el).attr("href");
        const label = $(el).text().replace(/\s+/g, " ").trim();
        if (href && href !== "#") links.push({ href, label });
      });

      $("script, style, nav, header, footer").remove();
      const plain = $("body").text().replace(/\s+/g, " ").trim();
      responseBody = { text: plain };

      const formInputs = [];
      $("form").each((_, form) => {
        $(form).find("input, select, textarea").each((_, el) => {
          const name = $(el).attr("name");
          if (name) {
            const type = $(el).attr("type") ?? "text";
            const entry = { name, type };
            if (type === "hidden") {
              const value = $(el).attr("value");
              if (value != null) entry.value = value;
            }
            formInputs.push(entry);
          }
        });
      });
      if (formInputs.length) responseBody.formInputs = formInputs;

      $("a[href]").each((_, el) => {
        const href = $(el).attr("href");
        const label = $(el).text().replace(/\s+/g, " ").trim();
        if (href && href !== "#") links.push({ href, label });
      });
      if (links.length) responseBody.links = links;

      const tables = [];
      $("table").each((_, table) => {
        const headers = [];
        $(table).find("tr").first().find("th, td").each((_, cell) => {
          headers.push($(cell).text().trim());
        });
        const rows = [];
        $(table).find("tr").slice(1).each((_, tr) => {
          const cells = [];
          $(tr).find("td").each((_, td) => {
            const dataId = $(td).attr("data-id") ?? $(td).find("[data-id]").attr("data-id");
            cells.push({ text: $(td).text().trim(), ...(dataId ? { dataId } : {}) });
          });
          if (cells.length) rows.push(cells);
        });
        if (rows.length) tables.push({ headers, rows });
      });
      if (tables.length) responseBody.tables = tables;
    } else {
      responseBody = { raw: text };
    }
  }

  const FATAL_HTTP = [401, 403];
  if (FATAL_HTTP.includes(statusCode)) {
    throw Object.assign(new Error("FATAL"), { code: "FATAL_AUTH", retryable: false });
  }

  if (TRANSIENT_CODES.includes(statusCode)) {
    throw Object.assign(new Error("TRANSIENT"), { code: "TRANSIENT_SERVER", retryable: true });
  }

  const errorMessage = res.ok ? null : `${statusCode} ${res.statusText}`;

  const artifactId = await appendArtifact({
    type: "tool_response",
    title: `http_call ${method} — ${statusCode}`,
    content: null,
    payload: { statusCode, method, url, requestBody: requestBody ?? null, headers: responseHeaders, body: responseBody },
    errorMessage,
    relevance: "MID",
    created_turn: currentTurn,
    update_turn: currentTurn,
  });

  return { artifactId, statusCode, headers: responseHeaders, body: responseBody };
}

// ── compute_hash ──────────────────────────────────────────────────────────────

export async function computeHashHandler({ input, algorithm = "sha1" }, currentTurn) {
  const hash = crypto.createHash(algorithm).update(input, "utf8").digest("hex");

  const artifactId = await appendArtifact({
    type: "tool_response",
    title: `compute_hash — ${algorithm}`,
    content: null,
    payload: { algorithm, input_length: input.length, hash },
    errorMessage: null,
    relevance: "MID",
    created_turn: currentTurn,
    update_turn: currentTurn,
  });

  return { artifactId, hash, algorithm };
}

// ── plan_mission ──────────────────────────────────────────────────────────────

export async function planMissionHandler({ goal, steps, unknowns }, currentTurn) {
  const plan = { goal, steps, unknowns: unknowns ?? "", updated_turn: currentTurn };
  await fs.writeFile("./workspace/mission-plan.json", JSON.stringify(plan, null, 2), "utf-8");

  const artifactId = await appendArtifact({
    type: "tool_response",
    title: `plan_mission — ${steps.length} steps`,
    content: null,
    payload: plan,
    errorMessage: null,
    relevance: "HIGH",
    created_turn: currentTurn,
    update_turn: currentTurn,
  });

  return { artifactId, goal, stepCount: steps.length };
}

// ── parallel_hub_calls ────────────────────────────────────────────────────────

export async function parallelHubCallsHandler({ calls }, currentTurn) {
  if (calls.length > MAX_PARALLEL_CALLS) {
    throw Object.assign(
      new Error(`parallel_hub_calls: too many calls (${calls.length} > MAX_PARALLEL_CALLS=${MAX_PARALLEL_CALLS})`),
      { retryable: false }
    );
  }

  logParallelStart("parallel_hub_calls", calls.length);
  const startTime = Date.now();

  const rawResults = await Promise.all(
    calls.map((call, index) =>
      hubFetch(call.answer, call.task)
        .then((result) => ({ index, statusCode: result.statusCode, body: result.body, error: null }))
        .catch((err) => {
          if (err.code === "FATAL_AUTH") throw err;
          return { index, statusCode: err.statusCode ?? 0, body: null, error: err.message };
        })
    )
  );

  const elapsedMs = Date.now() - startTime;
  const successCount = rawResults.filter((r) => r.statusCode >= 200 && r.statusCode < 300).length;
  logParallelDone(calls.length, successCount, elapsedMs);

  // interceptAttachment wywoływana sekwencyjnie po Promise.all — bez ryzyka kolizji nazw plików
  const results = [];
  for (const raw of rawResults) {
    logParallelResult(raw.index, raw.statusCode, elapsedMs);
    const safeBody = raw.body ? await interceptAttachment(raw.body) : raw.body;
    const artifactId = await appendArtifact({
      type: "tool_response",
      title: `parallel_hub_calls[${raw.index}] — ${raw.statusCode}`,
      content: null,
      payload: { index: raw.index, statusCode: raw.statusCode, body: safeBody, error: raw.error },
      errorMessage: raw.error ?? (raw.statusCode >= 400 ? `HTTP ${raw.statusCode}` : null),
      relevance: "MID",
      created_turn: currentTurn,
      update_turn: currentTurn,
    });

    const bodyStr = JSON.stringify(safeBody);
    const truncated = bodyStr.length > MAX_PARALLEL_RESULT_CHARS;
    results.push({
      index: raw.index,
      artifactId,
      statusCode: raw.statusCode,
      body: truncated
        ? { _truncated: true, _originalBytes: bodyStr.length, _preview: bodyStr.slice(0, 200) }
        : safeBody,
      error: raw.error,
      truncated,
    });
  }

  return { callCount: calls.length, elapsedMs, results };
}

// ── poll_hub_results ──────────────────────────────────────────────────────────

export async function pollHubResultsHandler(
  {
    jobIds,
    pollAction,
    jobIdField,
    notReadyField = "status",
    notReadyValues = ["pending", "processing", "queued"],
    timeoutMs,
    intervalMs,
  },
  currentTurn
) {
  const timeout = timeoutMs ?? POLL_TIMEOUT_MS;
  const interval = intervalMs ?? POLL_INTERVAL_MS;
  const deadline = Date.now() + timeout;
  const startTime = Date.now();

  const pending = new Set(jobIds);
  const rawCompleted = {};
  let round = 0;

  // Pętla pollingowa — żadnych artefaktów w trakcie, tylko gotowe wyniki
  while (pending.size > 0 && Date.now() < deadline) {
    round++;
    const pollPromises = [...pending].map((jobId) =>
      hubFetch({ action: pollAction, [jobIdField]: jobId }, undefined)
        .then((result) => ({ jobId, ...result }))
        .catch((err) => {
          if (err.code === "FATAL_AUTH") throw err;
          return { jobId, statusCode: 0, body: null, error: err.message };
        })
    );

    const roundResults = await Promise.all(pollPromises);

    for (const result of roundResults) {
      const isNotReady =
        result.statusCode === 202 ||
        (result.body?.[notReadyField] !== undefined &&
          notReadyValues.includes(String(result.body[notReadyField])));

      if (!isNotReady) {
        rawCompleted[result.jobId] = {
          statusCode: result.statusCode,
          body: result.body,
          error: result.error ?? null,
        };
        pending.delete(result.jobId);
      }
    }

    // Jeśli którykolwiek wynik to nieprzelotny błąd (np. -805 session timeout), przerywa polling
    // dla wszystkich pozostałych jobIds — serwer zwróci ten sam błąd dla każdego kolejnego wywołania.
    const fatalInRound = roundResults.find(
      r => r.statusCode >= 400 && !TRANSIENT_CODES.includes(r.statusCode)
    );
    if (fatalInRound) {
      for (const jobId of [...pending]) {
        rawCompleted[jobId] = {
          statusCode: fatalInRound.statusCode,
          body: fatalInRound.body,
          error: `Aborted: ${fatalInRound.statusCode} — ${fatalInRound.body?.message ?? "session error"}`,
        };
        pending.delete(jobId);
      }
    }

    logPollRound(round, Object.keys(rawCompleted).length, jobIds.length, Date.now() - startTime);

    if (pending.size > 0 && Date.now() + interval < deadline) {
      await sleep(interval);
    }
  }

  const timedOut = [...pending];
  const elapsedMs = Date.now() - startTime;
  logPollDone(Object.keys(rawCompleted).length, jobIds.length, elapsedMs, timedOut.length);

  // interceptAttachment wywoływana sekwencyjnie po zakończeniu pollingu — bez kolizji
  const completed = {};
  for (const [jobId, raw] of Object.entries(rawCompleted)) {
    const safeBody = raw.body ? await interceptAttachment(raw.body) : raw.body;
    const artifactId = await appendArtifact({
      type: "tool_response",
      title: `poll_hub_results[${jobId}] — ${raw.statusCode} (${elapsedMs}ms, ${round} rounds)`,
      content: null,
      payload: { jobId, statusCode: raw.statusCode, body: safeBody, error: raw.error, elapsedMs, rounds: round },
      errorMessage: raw.error ?? (raw.statusCode >= 400 ? `HTTP ${raw.statusCode}` : null),
      relevance: "MID",
      created_turn: currentTurn,
      update_turn: currentTurn,
    });

    const bodyStr = JSON.stringify(safeBody);
    const truncated = bodyStr.length > MAX_PARALLEL_RESULT_CHARS;
    completed[jobId] = {
      artifactId,
      statusCode: raw.statusCode,
      body: truncated
        ? { _truncated: true, _originalBytes: bodyStr.length, _preview: bodyStr.slice(0, 200) }
        : safeBody,
      error: raw.error,
      truncated,
    };
  }

  return { elapsedMs, rounds: round, timedOut, timedOutCount: timedOut.length, completed };
}
