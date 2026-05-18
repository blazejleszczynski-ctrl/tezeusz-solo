# Tezeusz Solo v2.0a — Module Reference

General-purpose AI agent. Executes arbitrary missions — synchronous and asynchronous — through a turn loop. New compared to v1.0: parallel HTTP calls (`parallel_hub_calls`, `poll_hub_results`), mandatory mission plan as the first tool call (`plan_mission`), Base64 attachment interception in async results.

---

## Entry point

### app.js
- **Purpose:** Environment initialization and agent loop startup.
- **Input:** `zadania/zadanie.md` (mission description); `.env` variables.
- **Output:** Completion status passed to `shutdown()`.
- **Responsibilities:** reads the mission, replaces the `HUB_API_KEY` placeholder, calls `startupProcedure()`, fetches `getPlanMandate()` and appends it to the mission text, runs `run(task)`, handles `SIGINT` and uncaught exceptions.
- **Note:** `planMandate` is empty when a plan already exists (`RESUME_SESSION=true`) — the agent does not receive a redundant mandate.

---

## Configuration

### src/config.js
- **Purpose:** Central loader and exporter of `.env` parameters.
- **Input:** Environment variables.
- **Output:** Constants imported by all modules.
- **Key constants:**
  - `HUB_API_KEY`, `HUB_ENDPOINT`, `MISSION_NAME` — mission identity
  - `OPENROUTER_API_KEY`, `MODEL_TEZEUSZ` — LLM access
  - `GROQ_API_KEY`, `GROQ_TRANSCRIPTION_*` — Groq (optional, for `handlersMedia.js`)
  - `MAX_TOOL_CALLS_PER_TURN`, `MAX_TOOL_RESULT_CHARS`, `MAX_ARTIFACT_FIELD_CHARS` — token guards
  - `RESUME_SESSION`, `LOOP_DEFINITION`, `KEEP_ARTIFACT_ALIVE` — session management
  - `POLL_TIMEOUT_MS`, `POLL_INTERVAL_MS`, `MAX_PARALLEL_CALLS`, `MAX_PARALLEL_RESULT_CHARS` — **new in v2.0a**: async control

---

## Tools

### src/tools/tools.js
- **Purpose:** Definitions of all 6 core agent tools (JSON schemas for the LLM).
- **Exports:**
  - `hubToolDefinition` — `hub_call`: single synchronous hub call with auto-auth
  - `httpCallDefinition` — `http_call`: external HTTP services (not hub); handles JSON, form-urlencoded, HTML
  - `computeHashDefinition` — `compute_hash`: MD5/SHA1/SHA256 hash of a string
  - `planMissionDefinition` — `plan_mission` **new**: writes mission plan to disk; required as the first tool call
  - `parallelHubCallsDefinition` — `parallel_hub_calls` **new**: N independent hub calls via `Promise.all()`
  - `pollHubResultsDefinition` — `poll_hub_results` **new**: polls N jobIds in parallel until timeout

### src/tools/handlers.js
- **Purpose:** Implementation of all 6 handlers + internal utilities.
- **Input:** `(args, currentTurn)` for each handler.
- **Output:** `{ artifactId, ... }` — each handler writes its own artifact and returns its ID.

**Internal utilities (not exported):**
- `sleep(ms)` — `Promise`-based delay; used by `pollHubResultsHandler`
- `interceptAttachment(body)` — if `body.attachment` exists, saves the Base64 payload to a temp file and replaces it with a reference; called sequentially after `Promise.all()` (never inside `hubFetch`) to avoid filename timestamp collisions
- `hubFetch(answer, taskOverride)` — raw HTTP to the hub; throws `FATAL_AUTH` on 401; returns all other status codes normally; used by both async handlers

**Hub error classification:**
| Code | Class | Reaction |
|---|---|---|
| 401 | FATAL | throws exception → shutdown |
| 429, 500–504 | TRANSIENT | `hub_call` retries; async → returned as error result |
| everything else (400, 403, 404, 422, 2xx) | DOMAIN | full response body passed to agent as result |

**Handlers:**
- `hubCallHandler` — sequential hub call with auto-retry for TRANSIENT; `interceptAttachment` after response
- `httpCallHandler` — external HTTP; cookie jar per hostname; manual redirect-following (preserves `Set-Cookie` on each hop); HTML → cheerio (text, formInputs, links, tables); 401/403 = FATAL
- `computeHashHandler` — `crypto.createHash`; relevance MID
- `planMissionHandler` — writes plan to `workspace/mission-plan.json` directly (not via schema response); relevance HIGH
- `parallelHubCallsHandler` — `Promise.all()` on N `hubFetch` calls; sequential write of N separate artifacts; body truncated in tool result if > `MAX_PARALLEL_RESULT_CHARS` (artifact always stores full body)
- `pollHubResultsHandler` — polling loop with `sleep(interval)`; artifacts only for ready results (not for "not ready" rounds); "ready" = status ≠ 202 AND `body[notReadyField]` ∉ `notReadyValues`; 4xx treated as ready

### src/tools/toolIndex.js
- **Purpose:** Merges core tools into an array and map for `orch.js`.
- **Exports:** `toolDefinitions[]` (array for LLM API), `toolHandlers{}` (name → function map).
- **Note:** Contains commented-out imports for optional mission tools (`toolsMedia.js`, `handlersMedia.js`).

---

## Orchestrator

### src/orch.js
- **Purpose:** Main agent loop — LLM turns until mission completion.
- **Input:** `task` (mission text, including optional `planMandate`).
- **Output:** status `"completed"` | `"error"` | `"max_steps_reached"` | `"looped"`.
- **Turn flow:**
  1. `degradeRelevance()` — MID → LOW after `KEEP_ARTIFACT_ALIVE` turns
  2. `contextCleaner()` — removes LOW from disk (when `CONTEXT_CLEANER_WORKING=true`)
  3. Read `mission-plan.json`, `artifact-relevance.json`, `artifact-summary.json`
  4. `buildPrompt()` — system prompt + task + plan + HIGH/MID/last_turn artifacts
  5. Inner tool call loop: LLM → tool call? → execute → append result → back to LLM
  6. After `MAX_TOOL_CALLS_PER_TURN`: call without tools → force JSON schema
  7. JSON schema response validation (`validateSchema`)
  8. `processResponse()` — save LLM note, update plan, relevance, summary
  9. Guardrails: `mission_completed`, `MAX_STEPS_PER_SESSION`, `consecutiveNoProgress`

### src/chatCall.js
- **Purpose:** LLM call via OpenRouter API.
- **Input:** `{ messages, tools }`.
- **Output:** raw OpenRouter response.
- **Error handling:** retry with exponential backoff for TRANSIENT (429, 500–504); FATAL for 400/401/403; token counting via `addTokens()`.
- **Note:** `response_format: json_object` disabled for Anthropic models (different API).

### src/promptBuilder.js
- **Purpose:** Compose messages for the LLM.
- **Export:** `buildPrompt({ systemPrompt, task, plan, relevanceTable, midSummaries, highArtifacts, lastTurnArtifacts })`.
- **Message structure:** `system` → `user<task>` → `user<session_context>` (if resume) → `user<plan>` → `user<artifact_relevance>` → `user<artifact_summaries>` → `user<artifacts_high>` → `user<last_turn_artifacts>`.
- Large fields are trimmed by `truncateLargeFields()` to `MAX_ARTIFACT_FIELD_CHARS`.
- Anthropic models: `cache_control ephemeral` on system and task messages.

---

## Helpers

### src/helpers/startup.js
- **Purpose:** Workspace initialization and session management.
- **Exports:**
  - `startupProcedure()` — creates workspace, archives previous files to `arch/<n>/`, initializes JSON files; with `RESUME_SESSION=true` restores `LLM_call_turn`
  - `getPlanMandate()` — **new in v2.0a**: reads `mission-plan.json`; if `steps` is empty → returns mandate string; if plan exists → returns `""`
  - Mutable counters: `LLM_call_turn`, `tool_call_turn`, `consecutiveNoProgress` + incrementers/reset

### src/helpers/artifacts.js
- **Purpose:** Artifact CRUD on disk.
- **Files:** `workspace/mission-artifact.json` (full data), `workspace/artifact-relevance.json` (relevance table).
- **Exports:**
  - `appendArtifact(artifact)` → `artifactId` (`art-N` by counting entries)
  - `filterByRelevance(relevance)` → artifacts with the given relevance
  - `getLastTurnArtifacts(turn)` → artifacts from the last turn (for `last_turn_artifacts` in prompt)

### src/helpers/helpers.js
- **Purpose:** Processing the agent's schema response.
- **Export:** `processResponse(response, currentTurn)` — calls sequentially:
  - `saveLlmNote()` — saves `llm_note` as an artifact of type `llm_note`
  - `updatePlan()` — updates step statuses and appends new steps to `mission-plan.json`
  - `updateRelevance()` — applies `new_artifacts_relevance` and `update_relevance` to the relevance table
  - `saveSummary()` — saves `artifact_summary` to `artifact-summary.json`

### src/helpers/degradeRelevance.js
- **Purpose:** Automatic aging of MID artifacts.
- **Logic:** if `LLM_call_turn - entry.update_turn > KEEP_ARTIFACT_ALIVE` → MID becomes LOW.
- Called at the start of each turn by `orch.js`.

### src/helpers/contextCleaner.js
- **Purpose:** Removes LOW artifacts from disk (when `CONTEXT_CLEANER_WORKING=true`).
- Called after `degradeRelevance()` each turn; no-op when the flag is disabled.

### src/helpers/logger.js
- **Purpose:** Unified logging to terminal (ANSI) and NDJSON file.
- **Core exports:** `logInfo`, `logWarn`, `logError`, `logSuccess`, `logTurn`, `logTool`, `logFile`.
- **New in v2.0a — async exports:**
  - `logParallelStart(toolName, count)` — `[PARALLEL] starting N calls`
  - `logParallelResult(index, statusCode, elapsedMs)` — `[PARALLEL] [N] ✓/✗ status (Xms)`
  - `logParallelDone(total, successCount, elapsedMs)` — `[PARALLEL] Done: N/M ok in Xms`
  - `logPollRound(round, readyCount, totalCount, elapsedMs)` — `[POLL] Round N: R/T ready`
  - `logPollDone(readyCount, totalCount, elapsedMs, timedOutCount)` — `[POLL] complete/timed out`
- Log file: `workspace/logs/run-<ISO-timestamp>.log` (NDJSON, one record per line).

### src/helpers/validateSchema.js
- **Purpose:** Validates the agent's JSON schema response.
- **Export:** `validateSchema(raw)` → `{ valid, parsed }` or `{ valid: false, message }`.
- **Schema fields:** `is_progress`, `mission_completed`, `artifact_summary`, `llm_note`, `new_artifacts_relevance`, `update_relevance`, `plan_status_updates`, `new_plan_steps`.
- Fills in default empty arrays for omitted optional fields.

### src/helpers/tokenCount.js
- **Purpose:** In-memory token usage accumulation.
- **Exports:** `addTokens({ input, output, cached })`, `getTokenSummary()` → `{ total, input, output, cached, cachedPercent }`.
- Called by `chatCall.js` after each successful LLM call; summary printed by `shutdown()`.

### src/helpers/shutdown.js
- **Purpose:** Controlled teardown — prints token summary and mission status.

### src/helpers/hello.js
- **Purpose:** Startup banner in the terminal — agent name, model, mission, task preview.

---

## System prompt and workspace

### prompts/systemPrompt.md
- **Purpose:** Meta-instruction for the agent (how to work, not what to do).
- **Key sections:**
  - Response format: mandatory JSON schema in every message
  - **Section 2** — `plan_mission` as the first tool call; no action before the plan
  - **Section 3** — call one tool at a time
  - **Section 3a (new)** — identifying parallel phases; when to use `parallel_hub_calls` vs `poll_hub_results`; async pattern (start → parallel queue → poll → compute → done)
  - Tool quick reference table (`plan_mission` always first)
  - Relevance rules (HIGH/MID/LOW) with async artifact examples

### workspace/ (generated at runtime)
- `mission-plan.json` — mission plan; initialized as `{}`, populated by `plan_mission` handler
- `mission-artifact.json` — array of all session artifacts
- `artifact-relevance.json` — table of `[artifactId, relevance, update_turn]`
- `artifact-summary.json` — table of `[artifactId, artifact_summary]`
- `logs/run-<ts>.log` — NDJSON log of the current session
- `arch/<n>/` — archives of previous sessions

---

## Startup sequence

```
node app.js
    │
    ├── readFileSync("zadania/zadanie.md")  → task
    ├── startupProcedure()                 → archive workspace, initialize JSON files
    ├── getPlanMandate()                   → "" or "[SYSTEM MANDATE] ..."
    ├── hello(planMandate + task)          → terminal banner
    │
    └── run(planMandate + task)
            │
            └── while(true)  [turn N]
                    │
                    ├── degradeRelevance()           MID → LOW after KEEP_ARTIFACT_ALIVE turns
                    ├── contextCleaner()             remove LOW from disk (optional)
                    ├── readJson(plan, relevance, summary)
                    ├── buildPrompt(...)             system+task+plan+artifacts
                    │
                    └── while(true)  [tool call loop]
                            │
                            ├── chatCall({ messages, tools })
                            │       └── [finish_reason: tool_calls]
                            │               │
                            │               ├── executeTool(hub_call)
                            │               ├── executeTool(plan_mission) → mission-plan.json + artifact
                            │               ├── executeTool(parallel_hub_calls)
                            │               │       └── Promise.all(hubFetch×N)
                            │               │               └── seq: interceptAttachment × N
                            │               │               └── seq: appendArtifact × N
                            │               ├── executeTool(poll_hub_results)
                            │               │       └── while(pending) { Promise.all(hubFetch×N) + sleep }
                            │               │               └── seq: interceptAttachment × ready
                            │               │               └── seq: appendArtifact × ready
                            │               └── [limit → force JSON without tools]
                            │
                            └── [finish_reason: stop → JSON schema]
                                    │
                                    ├── validateSchema(raw)
                                    └── processResponse(schema)
                                            ├── saveLlmNote
                                            ├── updatePlan
                                            ├── updateRelevance
                                            └── saveSummary
                    │
                    ├── mission_completed → return "completed"
                    ├── LLM_call_turn ≥ MAX_STEPS → return "max_steps_reached"
                    └── consecutiveNoProgress ≥ LOOP_DEFINITION → return "looped"
```

---

## Switching missions

Change only:
1. `.env` → `MISSION_NAME`, `POLL_TIMEOUT_MS`, `POLL_INTERVAL_MS`, `MAX_PARALLEL_CALLS`
2. `zadania/zadanie.md` → mission description
3. (optional) `src/tools/toolIndex.js` → uncomment `toolsMedia.js` or add mission-specific tools

Core files (`orch.js`, `chatCall.js`, `promptBuilder.js`, `helpers/*`) remain unchanged.

---

## Changelog

### 2026-05-17 — eliminate HIGH artifact duplication in lastTurnArtifacts
- Files: `src/orch.js`, `src/tools/handlersMisja.js`
- Change: `lastTurnArtifacts` now excludes both LOW and HIGH artifacts (HIGH are already in `<artifacts_high>`, LOW are irrelevant); default relevance of `fetch_notes` changed from HIGH to MID
- Why: HIGH artifact appeared twice in the same prompt — once in full in `<artifacts_high>`, once truncated in `<last_turn_artifacts>`; large ZIP files would enter context uncapped

### 2026-05-17 — mission tool fetch_notes (task 19: filesystem)
- Files: `src/tools/toolsMisja.js`, `src/tools/handlersMisja.js`, `src/tools/toolIndex.js`
- Change: added `fetch_notes` tool that downloads a ZIP with notes, extracts files to `workspace/notes/`, and returns their content as a HIGH artifact
- Why: `http_call` cannot handle binary ZIP archives; task 19 requires downloading and analyzing notes

### 2026-05-17 — limit LLM context growth
- Files: `src/config.js`, `src/promptBuilder.js`, `src/orch.js`
- Change: (1) `lastTurnArtifacts` — each artifact from the previous turn capped to 2000 chars of payload (`capArtifact`) instead of sending full data; (2) LOW artifacts excluded from `lastTurnArtifacts` and from the relevance table sent to the LLM; (3) sliding window in inner loop — keeps last `TOOL_CALL_WINDOW=8` call pairs, drops older ones
- Why: input tokens grew to 25 000 — a weather response (84-row JSON) and 22 artifacts from turn 1 were sent in full to every subsequent turn

### 2026-05-17 — hub_call answer: object → oneOf [object, array] for batch mode
- Files: `src/tools/tools.js`
- Change: `answer` schema in `hubToolDefinition` changed from `type: "object"` to `oneOf: [object, array]` — the LLM can now pass an array of actions directly as `answer` for batch mode
- Why: agent could not send a valid batch because the schema enforced an object; the LLM follows the schema and wrapped the array in an object that the server rejected (400, failed_index: 0)

### 2026-05-17 — fetch_notes replaced by download_binary + extract_zip
- Files: `src/tools/toolsMisja.js`, `src/tools/handlersMisja.js`, `src/tools/toolIndex.js`, `prompts/systemPrompt.md`, `src/tools/handlers.js`
- Change: monolithic `fetch_notes` split into two generic tools: `download_binary` (downloads any binary file to `workspace/downloads/`, returns `filePath`) and `extract_zip` (unpacks ZIP from a local path, returns file contents as HIGH artifact); guardrail in `httpCallHandler` updated to new names; quick reference table in system prompt updated
- Why: better separation of concerns, reusable for any binary resource

### 2026-05-17 — fix toolsMisja.js format: input_schema → parameters
- Files: `src/tools/toolsMisja.js`
- Change: `fetchNotesDefinition` rewritten from Anthropic format (`input_schema`, no `type:"function"`) to OpenAI format (`type:"function"`, `function:{name,description,parameters}`) consistent with the rest of `tools.js`
- Why: OpenRouter rejected the non-conforming format — `fetch_notes` was invisible to the LLM the entire time; this was the root cause of the whole problem

### 2026-05-17 — binary guardrail in httpCallHandler
- Files: `src/tools/handlers.js`
- Change: `httpCallHandler` detects binary content-type (ZIP/octet-stream/PDF/image) and instead of returning garbage `body.raw` returns an artifact with an error message pointing to `fetch_notes`
- Why: description changes and the quick reference table were not enough — the LLM has a strong prior of "URL → http_call"; a guardrail in code gives the LLM an unambiguous signal in the tool result

### 2026-05-17 — fetch_notes added to quick reference table in system prompt
- Files: `prompts/systemPrompt.md`
- Change: added `fetch_notes` row to the "Tool quick reference" table; `http_call` entry supplemented with "text/JSON only" — the LLM gets a tool-selection signal from the table, not just from tool descriptions
- Why: agent ignored `fetch_notes` because the tool was not in the table; matched "download URL" → `http_call`

### 2026-05-17 — binary warning in http_call + generalized fetch_notes description
- Files: `src/tools/tools.js`, `src/tools/toolsMisja.js`
- Change: added explicit prohibition in `http_call` description against using it for binary files (ZIP/PDF/images); `fetch_notes` description generalized from "Natan's notes" to neutral — unambiguous signal to pick the dedicated tool over `http_call`
- Why: in task 19 the agent used `http_call` to download the ZIP — the handler reads binaries via `res.text()` and stores them as `body.raw` in the artifact; files were not extracted, notes unavailable

### 2026-05-17 — abort polling on session error + FIFO queue instruction
- Files: `src/tools/handlers.js`, `prompts/systemPrompt.md`
- Change: `pollHubResultsHandler` detects a non-transient 4xx in a polling round and immediately propagates that error to all remaining pending jobIds (instead of waiting until timeout); added instruction in system prompt about using `poll_hub_results` with dummy jobIds for FIFO queue APIs instead of sequential `hub_call({action:"getResult"})` calls
- Why: in task 17 the session expired before the agent collected unlock codes — the poller did not abort on -805 session timeout, and the agent burned its tool budget on repeated `getResult` calls returning the same error
