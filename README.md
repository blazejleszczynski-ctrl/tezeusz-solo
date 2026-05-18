# Tezeusz Solo v2.0a — General-Purpose AI Agent

A single-agent orchestrator that executes multi-step missions against an external API hub using Claude via OpenRouter. Handles both synchronous tasks and asynchronous job queues with parallel HTTP execution.

Built as part of the [AI_Devs 4](https://aidevs.pl) course (task series 17–19).

## What it does

The agent receives a mission description in natural language, plans it, then works autonomously in a turn-based loop:

1. **Plans first** — `plan_mission` is always the first tool call (enforced by system prompt + runtime mandate)
2. **Executes tools** — calls the hub, fetches external HTTP, downloads binaries, computes hashes
3. **Runs async workloads in parallel** — starts N jobs, then polls them simultaneously until all complete or timeout
4. **Manages context** — artifacts age from HIGH → MID → LOW; LOW entries are removed from disk to keep the LLM prompt below token limits
5. **Reports** — structured JSON schema response after every turn; mission completes when the agent signals `mission_completed: true`

## Key design decisions

| Decision | Why |
|---|---|
| Mandatory plan before any action | Prevents the agent from taking irreversible API steps before understanding the full task |
| `Promise.all()` for parallel hub calls | Async missions (e.g. job queues) were 3–5× slower with sequential polling |
| `interceptAttachment` runs after `Promise.all()`, never inside `hubFetch` | Parallel calls with identical timestamps caused file name collisions |
| Artifact relevance lifecycle (HIGH → MID → LOW) | Input tokens grew to 25 000+ when all artifacts were included every turn; relevance decay solved this without losing important context |
| Sliding window in tool call loop (last 8 pairs) | Prevents inner-loop context from exploding on tasks with many tool calls per turn |
| TRANSIENT errors returned as results (not thrown) for async tools | The agent decides whether to retry; throwing would abort the entire polling round |

## Architecture

```
app.js
└── src/orch.js              # main turn loop
    ├── src/chatCall.js      # OpenRouter API call + retry
    ├── src/promptBuilder.js # builds LLM messages from plan + artifacts
    ├── src/tools/
    │   ├── tools.js         # tool definitions (JSON schema for LLM)
    │   ├── handlers.js      # tool implementations
    │   └── toolIndex.js     # merges core + mission-specific tools
    └── src/helpers/
        ├── artifacts.js     # CRUD for artifact JSON files
        ├── degradeRelevance.js
        ├── contextCleaner.js
        ├── startup.js       # workspace init + session resume
        ├── validateSchema.js
        ├── logger.js        # ANSI terminal + NDJSON file log
        └── tokenCount.js
```

```mermaid
flowchart TD
    A[app.js] --> B[src/orch.js]
    A --> C[src/helpers/startup.js]
    A --> E[src/helpers/shutdown.js]

    B --> F[src/chatCall.js]
    B --> G[src/promptBuilder.js]
    B --> H[src/helpers/validateSchema.js]
    B --> I[src/helpers/helpers.js]
    B --> J[src/helpers/artifacts.js]
    B --> K[src/helpers/degradeRelevance.js]
    B --> L[src/helpers/contextCleaner.js]
    B --> M[src/tools/toolIndex.js]

    M --> N[src/tools/tools.js]
    M --> O[src/tools/handlers.js]

    O --> J
    O -->|hubFetch| HUB((HUB API))
    O -->|fetch| EXT((External HTTP))
    F -->|fetch| LLM((OpenRouter LLM))

    J --> WA[(workspace/mission-artifact.json)]
    J --> WR[(workspace/artifact-relevance.json)]
    I --> WP[(workspace/mission-plan.json)]
    P --> WL[(workspace/logs/)]
```

## Built-in tools

| Tool | Purpose |
|---|---|
| `plan_mission` | Write the mission plan — must be the first call |
| `hub_call` | Single synchronous call to the API hub |
| `parallel_hub_calls` | N independent hub calls via `Promise.all()` |
| `poll_hub_results` | Poll N job IDs in parallel until done or timeout |
| `http_call` | External HTTP (JSON / HTML / form-urlencoded); follows redirects, preserves cookies |
| `compute_hash` | MD5 / SHA1 / SHA256 |
| `download_binary` | Fetch binary file (ZIP, PDF) to `workspace/downloads/` |
| `extract_zip` | Unpack ZIP and return file contents as artifact |

## Getting started

```bash
cp .env.example .env
# Fill in OPENROUTER_API_KEY, HUB_ENDPOINT, HUB_API_KEY, MISSION_NAME
npm install
# Put your mission description in zadania/zadanie.md
npm start
```

To switch missions: update `.env` (MISSION_NAME, poll timeouts) and `zadania/zadanie.md`. Core files do not need to change.

Logs are written to `workspace/logs/run-<timestamp>.log` (NDJSON) and to the terminal with ANSI color coding.

## Tech stack

- **Runtime:** Node.js 20+ (ESM)
- **LLM:** Claude via OpenRouter (`chat/completions`)
- **HTML parsing:** cheerio
- **ZIP handling:** adm-zip
- **Config:** dotenv
