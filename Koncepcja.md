2026.05.17
# CEL
To jest plik koncepcji programu agentowego AI o nazwie **Tezeusz Solo v2.0a**

Tezeusz Solo v2.0a to wersja Tezeusza Solo (BL-16) z wbudowaną zdolnością do równoległego wykonywania operacji HTTP. Jest to **program ogólnego przeznaczenia** — może realizować dowolne misje, zarówno synchroniczne, jak i asynchroniczne. Nie jest profilowany pod żadne konkretne zadanie.

**Motywacja:** Część misji ma twarde limity czasowe, w których sekwencyjne wykonanie wszystkich operacji jest niemożliwe. Nowe narzędzia async (`parallel_hub_calls`, `poll_hub_results`) rozwiązują tę klasę problemów bez naruszania architektury orchestratora — agent nadal wywołuje jeden tool naraz, ale ten tool wewnętrznie używa `Promise.all()`.

---

## Zasada nadrzędna: nie profiluj agenta pod konkretne zadanie

Tezeusz Solo v2.0a ma działać dla dowolnej misji. Zmiany między zadaniami dotyczą wyłącznie:
- pliku `.env` (MISSION_NAME i inne zmienne konfiguracyjne)
- opcjonalnych plików narzędzi misyjnych (`toolsMisja.js`, `handlersMisja.js`) i aktualizacji `toolIndex.js`

Nigdy nie wpisuj do plików core nazw stron, URL-i, konkretnych akcji API ani żadnych danych specyficznych dla jednego zadania.

---

## Co zostaje bez zmian z BL-16

Następujące moduły są **kopiowane bez modyfikacji**:

- `app.js`
- `src/orch.js` — główna pętla (sekwencyjne tury, in-memory tool call chain)
- `src/chatCall.js`
- `src/promptBuilder.js`
- `src/helpers/artifacts.js`
- `src/helpers/contextCleaner.js`
- `src/helpers/degradeRelevance.js`
- `src/helpers/helpers.js`
- `src/helpers/shutdown.js`
- `src/helpers/startup.js`
- `src/helpers/tokenCount.js`
- `src/helpers/validateSchema.js`
- `src/helpers/hello.js`

---

## Co jest nowe lub zmienione w BL-17

| Plik | Status | Opis zmiany |
|---|---|---|
| `src/tools/tools.js` | ZMIENIONY | Rozszerzony — zawiera teraz WSZYSTKIE stałe narzędzia |
| `src/tools/handlers.js` | ZMIENIONY | Rozszerzony — zawiera teraz WSZYSTKIE stałe handlery |
| `src/tools/toolIndex.js` | ZMIENIONY | Uproszczony — importuje wyłącznie z tools.js/handlers.js + opcjonalne misyjne |
| `src/helpers/logger.js` | ZMIENIONY | Nowe funkcje logowania async |
| `src/config.js` | ZMIENIONY | Nowe parametry: `POLL_TIMEOUT_MS`, `POLL_INTERVAL_MS`, `MAX_PARALLEL_CALLS`, `MAX_PARALLEL_RESULT_CHARS` |
| `prompts/systemPrompt.md` | ZMIENIONY | Nowa sekcja "Async Phase Planning", zaktualizowana sekcja "Create a plan" |
| `src/helpers/startup.js` | ZMIENIONY | Dodana funkcja `getPlanMandate()` |
| `app.js` | ZMIENIONY | Wywołuje `getPlanMandate()`, dołącza mandat do treści zadania |

Pliki `tools16.js`, `tools21.js`, `tools24.js` oraz ich handlery **nie istnieją** w BL-17. Ich zawartość albo trafiła do `tools.js`/`handlers.js`, albo do opcjonalnych plików misyjnych.

---

## Architektura narzędzi

### Nowy podział odpowiedzialności

```
src/tools/
├── tools.js            # WSZYSTKIE stałe narzędzia (6 funkcji)
├── handlers.js         # WSZYSTKIE stałe handlery (6 funkcji) + hubFetch + sleep wewnętrzne
├── toolIndex.js        # scala stałe + opcjonalne misyjne
└── toolsMedia.js       # OPCJONALNE: decode_media, transcribe_audio
    handlersMedia.js    # (tylko dla misji z audio/obrazem)
```

### Narzędzia stałe w tools.js

| Narzędzie | Pochodzenie | Przeznaczenie |
|---|---|---|
| `hub_call` | BL-16 tools.js | Komunikacja z hubem (pojedyncze wywołanie) |
| `http_call` | BL-16 tools16.js | Zewnętrzne serwisy HTTP poza hubem |
| `compute_hash` | BL-16 tools24.js | Haszowanie MD5/SHA1/SHA256 |
| `plan_mission` | NOWE | Zapisuje inicjalny plan misji do mission-plan.json |
| `parallel_hub_calls` | NOWE | Równoległe N wywołań hubu przez `Promise.all()` |
| `poll_hub_results` | NOWE | Polling N jobId równolegle do timeout |

### toolIndex.js

```javascript
// src/tools/toolIndex.js
import {
  hubToolDefinition,
  httpCallDefinition,
  computeHashDefinition,
  planMissionDefinition,
  parallelHubCallsDefinition,
  pollHubResultsDefinition,
} from "./tools.js";
import {
  hubCallHandler,
  httpCallHandler,
  computeHashHandler,
  planMissionHandler,
  parallelHubCallsHandler,
  pollHubResultsHandler,
} from "./handlers.js";
// Opcjonalne narzędzia misyjne — odkomentuj gdy potrzebne:
// import { decodeMediaDefinition, transcribeAudioDefinition } from "./toolsMedia.js";
// import { decodeMediaHandler, transcribeAudioHandler } from "./handlersMedia.js";

export const toolDefinitions = [
  hubToolDefinition,
  httpCallDefinition,
  computeHashDefinition,
  planMissionDefinition,
  parallelHubCallsDefinition,
  pollHubResultsDefinition,
];

export const toolHandlers = {
  hub_call: hubCallHandler,
  http_call: httpCallHandler,
  compute_hash: computeHashHandler,
  plan_mission: planMissionHandler,
  parallel_hub_calls: parallelHubCallsHandler,
  poll_hub_results: pollHubResultsHandler,
};
```

---

## Narzędzia async — specyfikacja

### Zasada: każda odpowiedź async tworzy własny artefakt

Kluczowa różnica wobec pierwszej wersji koncepcji: narzędzia async **nie tworzą jednego zbiorczego artefaktu** na cały batch. Każdy indywidualny wynik — każde wywołanie z `parallel_hub_calls`, każdy ukończony jobId z `poll_hub_results` — zapisywany jest jako **osobny artefakt**.

**Dlaczego osobne artefakty:**
- Agent może ustawić różną relevance dla każdego wyniku niezależnie (dane pogodowe → HIGH, potwierdzenie startu → LOW)
- Spójność z `hub_call`: każde wywołanie → jeden artefakt, bez wyjątków
- Brak problemu truncacji zbiorczej: artefakt zawsze pełne ciało, niezależnie od rozmiaru
- Naturalne zarządzanie cyklem życia: różne dane z tej samej operacji mają różny czas przydatności

**Przepływ tokenów:**
- Tool result zawiera pełne ciała (dla użycia w tej samej turze) — może zostać skrócony przez `MAX_TOOL_RESULT_CHARS`
- Artefakty na dysku zawsze mają **pełne ciało** (nigdy nie skrócone)
- Jeśli tool result zostanie skrócony przez orch.js: agent widzi truncację, pełne dane dostępne w `last_turn_artifacts` następnej tury

---

### `parallel_hub_calls` — równoległe wywołania hubu

**Przeznaczenie:** Kolejkowanie wielu niezależnych akcji hubu jednocześnie. Każde wywołanie tworzy własny artefakt. Wyniki wracają razem po zakończeniu wszystkich requestów.

**Definicja narzędzia:**

```javascript
export const parallelHubCallsDefinition = {
  type: "function",
  function: {
    name: "parallel_hub_calls",
    description:
      "Execute multiple hub requests simultaneously using parallel HTTP calls. " +
      "Use when you need to queue several independent hub actions at once. " +
      "All calls share the same authentication. " +
      "Each call result is saved as a separate artifact — set relevance individually. " +
      "Returns results in call order with their artifactIds and bodies. " +
      "DOMAIN errors (4xx) are returned as results, not thrown. " +
      "FATAL errors (401) stop the agent immediately. " +
      "TRANSIENT errors are returned as results — retry is the agent's responsibility. " +
      "Max calls per invocation: MAX_PARALLEL_CALLS (default 10).",
    parameters: {
      type: "object",
      properties: {
        calls: {
          type: "array",
          description:
            "Array of hub call payloads to execute in parallel. Min 2, max MAX_PARALLEL_CALLS.",
          items: {
            type: "object",
            properties: {
              answer: {
                type: "object",
                description: "The answer payload for this hub call.",
                additionalProperties: true,
              },
              task: {
                type: "string",
                description: "Optional task override. Defaults to MISSION_NAME.",
              },
            },
            required: ["answer"],
          },
          minItems: 2,
        },
      },
      required: ["calls"],
    },
  },
};
```

**Handler:**

```javascript
export async function parallelHubCallsHandler({ calls }, currentTurn) {
  if (calls.length > MAX_PARALLEL_CALLS) {
    throw Object.assign(
      new Error(`parallel_hub_calls: too many calls (${calls.length} > MAX_PARALLEL_CALLS=${MAX_PARALLEL_CALLS})`),
      { retryable: false }
    );
  }

  logParallelStart("parallel_hub_calls", calls.length);
  const startTime = Date.now();

  // 1. Odpal wszystkie requesty równolegle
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

  // 2. Zapisz osobny artefakt dla każdego wyniku (sekwencyjnie — dla poprawnych ID)
  // interceptAttachment wywoływane tutaj (nie w hubFetch) — sekwencyjnie, bez ryzyka kolizji nazw plików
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

    // Body w tool result może być skrócone (orch.js MAX_TOOL_RESULT_CHARS), ale artefakt ma pełne ciało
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
```

**Format wyniku zwracanego do agenta (przykład dla 3 wywołań):**

```json
{
  "callCount": 3,
  "elapsedMs": 1240,
  "results": [
    { "index": 0, "artifactId": "art-5", "statusCode": 200, "body": { "jobId": "job-abc" }, "error": null, "truncated": false },
    { "index": 1, "artifactId": "art-6", "statusCode": 200, "body": { "jobId": "job-def" }, "error": null, "truncated": false },
    { "index": 2, "artifactId": "art-7", "statusCode": 400, "body": { "hint": "Zły parametr" }, "error": null, "truncated": false }
  ]
}
```

Agent otrzymuje `artifactId` dla każdego wyniku i ustawia relevance indywidualnie przez `new_artifacts_relevance`.

**Uwaga dot. TRANSIENT:** Brak automatycznego retry wewnątrz handlera — backoff jednego requesta opóźniałby cały `Promise.all()`. Handler zwraca błąd jako wynik — agent decyduje czy ponowić dla konkretnych indeksów.

---

### `poll_hub_results` — równoległe oczekiwanie na wyniki async

**Przeznaczenie:** Odbiór wyników wielu asynchronicznych jobów naraz. Odpytuje wszystkie jobId równolegle co `intervalMs` ms aż wszystkie będą gotowe lub upłynie `timeoutMs`. Każdy ukończony jobId tworzy własny artefakt.

**Kluczowa zasada:** Pośrednie rundy pollingowe **nie są zapisywane jako artefakty**. Artefakty powstają dopiero gdy wynik jest gotowy. Chroni to przed lawiną artefaktów "not ready".

**Definicja narzędzia:**

```javascript
export const pollHubResultsDefinition = {
  type: "function",
  function: {
    name: "poll_hub_results",
    description:
      "Poll the hub for results of multiple previously queued async jobs. " +
      "All jobIds are polled simultaneously every intervalMs milliseconds. " +
      "Stops when all results are ready or timeoutMs is reached. " +
      "Each completed jobId result is saved as a separate artifact — set relevance individually. " +
      "Intermediate polling rounds are NOT saved as artifacts — only ready results are. " +
      "A result is 'ready' when HTTP status is not 202 AND the body field " +
      "specified by notReadyField is not in notReadyValues. " +
      "Returns completed results (with artifactIds) and any jobIds that timed out.",
    parameters: {
      type: "object",
      properties: {
        jobIds: {
          type: "array",
          description: "Array of job IDs to poll for results.",
          items: { type: "string" },
          minItems: 1,
        },
        pollAction: {
          type: "string",
          description: "Hub action name used to fetch results (e.g. 'getResult').",
        },
        jobIdField: {
          type: "string",
          description: "Field name in the answer payload where the jobId is injected (e.g. 'resultId').",
        },
        notReadyField: {
          type: "string",
          description: "Body field to check for 'not ready' indicator. Default: 'status'.",
        },
        notReadyValues: {
          type: "array",
          description: "Values of notReadyField meaning result is not ready. Default: ['pending','processing','queued'].",
          items: { type: "string" },
        },
        timeoutMs: {
          type: "number",
          description: "Max ms to wait for all results. Default: POLL_TIMEOUT_MS from config.",
        },
        intervalMs: {
          type: "number",
          description: "Ms between polling rounds. Default: POLL_INTERVAL_MS from config.",
        },
      },
      required: ["jobIds", "pollAction", "jobIdField"],
    },
  },
};
```

**Handler:**

```javascript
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
  // Przechowuje pełne ciała wyników (do zapisu w artefaktach po zakończeniu)
  const rawCompleted = {};
  let round = 0;

  // 1. Pętla pollingowa — żadnych artefaktów w trakcie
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
          body: result.body,  // pełne ciało — do artefaktu
          error: result.error ?? null,
        };
        pending.delete(result.jobId);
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

  // 2. Zapisz osobny artefakt dla każdego ukończonego jobId (sekwencyjnie)
  // interceptAttachment wywoływane tutaj — sekwencyjnie, bez ryzyka kolizji nazw plików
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
```

**Format wyniku zwracanego do agenta:**

```json
{
  "elapsedMs": 3240,
  "rounds": 6,
  "timedOutCount": 0,
  "timedOut": [],
  "completed": {
    "job-abc": { "artifactId": "art-8", "statusCode": 200, "body": { "forecast": [...] }, "truncated": false },
    "job-def": { "artifactId": "art-9", "statusCode": 200, "body": { "maxWindSpeed": 25 }, "truncated": false },
    "job-ghi": { "artifactId": "art-10", "statusCode": 200, "body": { "requiredPower": 500 }, "truncated": false }
  }
}
```

Agent ustawia relevance osobno dla każdego jobId: `art-8 → HIGH` (dane pogodowe), `art-9 → HIGH` (specyfikacja turbiny), `art-10 → MID` (wymagania mocy — jednorazowe).

---

### `plan_mission` — inicjalny plan misji

**Przeznaczenie:** Zapisuje plan misji do `workspace/mission-plan.json` na początku sesji. Orch.js wstrzykuje ten plik do każdego promptu — agent widzi plan w każdej turze. Narzędzie wywoływane raz, jako **pierwsze tool call** w sesji.

**Dlaczego jako narzędzie (nie via new_plan_steps w schema response):** `new_plan_steps` jest przetwarzane przez `processResponse` dopiero na końcu tury — po wszystkich tool calli. Wywołanie `plan_mission` jako pierwszego tool call gwarantuje, że plan trafia do pliku PRZED kolejnymi akcjami w tej samej turze i jest dostępny od tury 2 we właściwym formacie dla `updatePlan`.

**Format mission-plan.json zgodny z `updatePlan` (helpers.js):** plan zawiera tablicę `steps` — `updatePlan` może dokładać kolejne kroki i aktualizować statusy przez pola schema response bez konfliktu.

**Definicja narzędzia:**

```javascript
export const planMissionDefinition = {
  type: "function",
  function: {
    name: "plan_mission",
    description:
      "Write the mission plan to disk. Call ONCE as your VERY FIRST tool call each session. " +
      "The plan is injected into every subsequent prompt — keep it updated via plan_status_updates. " +
      "Document: mission goal, ordered steps with dependencies, which steps can be parallelized. " +
      "Do NOT call hub_call, parallel_hub_calls, or any data-fetching tool before plan_mission.",
    parameters: {
      type: "object",
      properties: {
        goal: {
          type: "string",
          description: "One-sentence mission objective.",
        },
        steps: {
          type: "array",
          description: "Ordered list of steps to achieve the goal.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Short unique step ID (e.g. 's1')." },
              desc: { type: "string", description: "Step description." },
              status: { type: "string", enum: ["pending", "in_progress", "completed", "failed"], description: "Initial status." },
              dependsOn: { type: "array", items: { type: "string" }, description: "IDs of steps this step depends on." },
              parallel: { type: "boolean", description: "True if this step can run in parallel with others." },
            },
            required: ["id", "desc", "status"],
          },
          minItems: 1,
        },
        unknowns: {
          type: "string",
          description: "What you don't know yet — gaps that tool calls will fill in.",
        },
      },
      required: ["goal", "steps"],
    },
  },
};
```

**Handler:**

```javascript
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
```

**Uwaga:** relevance jest `HIGH` — plan powinien być widoczny w każdej turze. Orch.js i tak czyta `mission-plan.json` niezależnie od artefaktu, ale artefakt HIGH pozwala agentowi zobaczyć plan w `<artifacts_high>` obok innych kluczowych danych.

---

## Kontrola zużycia tokenów przy operacjach async

Wdrożone są **cztery niezależne warstwy ochrony**:

### Warstwa 1: `MAX_PARALLEL_CALLS` — limit batchu

Handler `parallel_hub_calls` odrzuca wywołanie jeśli `calls.length > MAX_PARALLEL_CALLS`. Agent nie może nieumyślnie odpytać 50 endpointów naraz.

```
Domyślnie: MAX_PARALLEL_CALLS = 10
```

Błąd jest zwracany jako DOMAIN — agent widzi komunikat i może podzielić batch na mniejsze.

### Warstwa 2: `MAX_PARALLEL_RESULT_CHARS` — truncacja body w tool result

Ciało każdego indywidualnego wyniku może być skrócone w **tool result** (tym co orch.js wstrzykuje do messages) jeśli przekracza limit. Artefakt na dysku zawsze przechowuje **pełne ciało**.

```
Domyślnie: MAX_PARALLEL_RESULT_CHARS = 3000
```

Przy truncacji w tool result agent widzi:
```json
{ "_truncated": true, "_originalBytes": 45000, "_preview": "pierwsze 200 znaków..." }
```

Pełne dane są w artefakcie. Jeśli agent potrzebuje pełnych danych:
- W tej turze: niedostępne (pełne ciało jest tylko w artefakcie na dysku)
- Następna tura: artefakt pojawi się w `last_turn_artifacts` z pełną treścią (do `MAX_ARTIFACT_FIELD_CHARS`)
- Kolejne tury: jeśli ustawiono HIGH → pojawi się w `artifacts_high` każdą turę

**Różnica od poprzedniej wersji koncepcji:** Poprzednio truncacja dotyczyła danych w artefakcie. Teraz artefakt ma zawsze pełne ciało — truncacja dotyczy wyłącznie tool result (dla ochrony in-turn context).

### Warstwa 3: Brak artefaktów pośrednich w pollingu

Rundy pollowania (`poll_hub_results`) nie zapisują artefaktów dla odpowiedzi "not ready". Artefakty tworzone są dopiero gdy wynik jest gotowy. Zapobiega lawinowemu narastaniu dziesiątek artefaktów "pending".

### Warstwa 4: `elapsedMs` w każdym wyniku async

Oba narzędzia async zawsze zwracają `elapsedMs`. Agent może śledzić pozostały budżet czasowy i planować kolejne kroki. System prompt instruuje agenta by uwzględniał ten czas przy zadaniach z limitem.

---

## Obsługa błędów HUB — klasyfikacja i przepływ

Program rozróżnia trzy klasy błędów zwracanych przez HUB. Klasyfikacja jest taka sama jak w BL-16, ale zachowanie różni się między `hub_call` a narzędziami async.

### Klasyfikacja kodów HTTP od HUBa

| HTTP | Klasa | Reakcja |
|---|---|---|
| 401 | `FATAL` | Rzuć wyjątek → orch.js wywołuje shutdown |
| 429, 500, 502, 503, 504 | `TRANSIENT` | Zależy od narzędzia (patrz niżej) |
| Wszystko inne (400, 403, 404, 422, 2xx) | `DOMAIN` | Przekaż pełne ciało do agenta jako wynik |

**Kluczowa decyzja: 403 = DOMAIN, nie FATAL.**
Serwer może używać 403 do blokowania konkretnych akcji/komend, nie całej sesji. `hubFetch` rzuca `FATAL_AUTH` tylko przy 401 — taka sama zasada jak w BL-16.

### Błędy DOMAIN jako źródło wiedzy o misji

Serwer HUB przy błędach 4xx często zwraca podpowiedzi dotyczące zadania — dozwolone wartości, ograniczenia, format odpowiedzi. **Błąd DOMAIN to nie awaria — to informacja.**

**Przepływ dla `hub_call` (sekwencyjnego):**

```
Agent wywołuje hub_call(answer: {...})
         ↓
  HUB zwraca HTTP 400, body: {"hint": "pitchAngle musi być z zakresu 0-90"}
         ↓
  hubCallHandler:
    → zapisuje pełne ciało do WŁASNEGO artefaktu (art-N)
    → zwraca {artifactId, statusCode: 400, body: {hint: "..."}} do messages
         ↓
Agent widzi body błędu jako wynik tool call.
Może ustawić: new_artifacts_relevance: [{artifactId:"art-N", relevance:"HIGH"}]
```

**Przepływ dla `parallel_hub_calls` (równoległego):**

```
Agent wywołuje parallel_hub_calls([call0, call1, call2])
         ↓
  call0 → 200 OK,  body: {jobId: "job-abc"}
  call1 → 400 ERR, body: {hint: "Brakuje pola startDate"}
  call2 → 200 OK,  body: {jobId: "job-ghi"}
         ↓
  parallelHubCallsHandler:
    → zapisuje art-5 dla call0 (relevance MID)
    → zapisuje art-6 dla call1 (relevance MID, errorMessage: "HTTP 400")
    → zapisuje art-7 dla call2 (relevance MID)
    → zwraca results z artifactId + body dla każdego
         ↓
Agent widzi results[1].statusCode=400 + results[1].body.hint + results[1].artifactId="art-6".
Może ustawić: new_artifacts_relevance: [{artifactId:"art-6", relevance:"HIGH"}]
```

Ciało błędu trafia do **własnego artefaktu** (art-6) — nie do zbiorczego. Agent może zarządzać relevance błędu niezależnie od sukcesu.

### Obsługa TRANSIENT — asymetria między narzędziami

| Narzędzie | TRANSIENT (429, 500 itp.) | Uzasadnienie |
|---|---|---|
| `hub_call` | Auto-retry z exponential backoff (do `MAX_LLM_RETRIES` prób) | Jeden request — czekanie nie kosztuje innych |
| `parallel_hub_calls` | Zwracany jako wynik z błędem, brak auto-retry | Backoff jednego requesta opóźniałby cały `Promise.all()` |
| `poll_hub_results` | Zwracany jako wynik z błędem dla danego jobId | J.w. — nie blokujemy pozostałych jobId |

Dla narzędzi async błąd TRANSIENT wygląda jak:
```json
{ "index": 1, "artifactId": "art-6", "statusCode": 429, "body": null, "error": "TRANSIENT_SERVER", "truncated": false }
```

Artefakt art-6 jest zapisany z `errorMessage: "TRANSIENT_SERVER"` i `payload.body: null`. Agent widzi błąd i decyduje o ponowieniu.

### Błędy 4xx w `poll_hub_results` — polling zakończony

Jeśli jobId zwróci 4xx podczas pollingu (np. 404 "wynik nie znaleziony"), handler traktuje to jako **wynik gotowy** — nie polluje dalej. Nieprawidłowy jobId nie powinien być pollowany w nieskończoność.

- Wynik trafia do `completed[jobId]` z danym statusCode
- Własny artefakt z `errorMessage: "HTTP 404"`
- Agent widzi 4xx i może zareagować (np. ponownie zakolejkować zadanie przez `hub_call`)

### Reguła zapisu artefaktów dla błędów HUB

**Reguła generalna:** Każde narzędzie zapisuje pełne ciało odpowiedzi HUBa do artefaktu — **niezależnie od kodu HTTP**. Ciało błędu nigdy nie jest odrzucane.

| Narzędzie | Artefakt dla DOMAIN (4xx) | Artefakt dla TRANSIENT | Ciało w artefakcie |
|---|---|---|---|
| `hub_call` | Własny artefakt z pełnym body | Brak (wyjątek rzucony przed zapisem) | Zawsze pełne |
| `parallel_hub_calls` | Własny artefakt per wywołanie | Własny artefakt z body: null | Zawsze pełne |
| `poll_hub_results` | Własny artefakt per jobId | Własny artefakt z body: null | Zawsze pełne |

---

## Logowanie operacji async

### Nowe funkcje logowania w logger.js

```javascript
// src/helpers/logger.js — nowe funkcje (dokładaj do istniejących)

export function logParallelStart(toolName, count) {
  console.log(chalk.cyan(`[PARALLEL] ${toolName}: starting ${count} calls...`));
  logFile({ event: "parallel_start", tool: toolName, count });
}

export function logParallelResult(index, statusCode, elapsedMs) {
  const ok = statusCode >= 200 && statusCode < 300;
  const mark = ok ? chalk.green("✓") : chalk.red("✗");
  console.log(chalk.cyan(`[PARALLEL]   [${index}] ${mark} ${statusCode} (${elapsedMs}ms)`));
  logFile({ event: "parallel_result", index, statusCode, elapsed_ms: elapsedMs });
}

export function logParallelDone(total, successCount, elapsedMs) {
  console.log(chalk.cyan(`[PARALLEL] Done: ${successCount}/${total} ok in ${elapsedMs}ms`));
  logFile({ event: "parallel_done", total, success: successCount, elapsed_ms: elapsedMs });
}

export function logPollRound(round, readyCount, totalCount, elapsedMs) {
  console.log(chalk.cyan(`[POLL] Round ${round}: ${readyCount}/${totalCount} ready (${elapsedMs}ms elapsed)`));
  logFile({ event: "poll_round", round, ready: readyCount, total: totalCount, elapsed_ms: elapsedMs });
}

export function logPollDone(readyCount, totalCount, elapsedMs, timedOutCount) {
  const status = timedOutCount === 0 ? chalk.green("complete") : chalk.yellow(`${timedOutCount} timed out`);
  console.log(chalk.cyan(`[POLL] ${status}: ${readyCount}/${totalCount} ready in ${elapsedMs}ms`));
  logFile({ event: "poll_done", ready: readyCount, total: totalCount, elapsed_ms: elapsedMs, timed_out: timedOutCount });
}
```

### Nowe zdarzenia w NDJSON

```json
{"ts":"...","event":"parallel_start","tool":"parallel_hub_calls","count":3}
{"ts":"...","event":"parallel_result","index":0,"statusCode":200,"elapsed_ms":512}
{"ts":"...","event":"parallel_result","index":2,"statusCode":200,"elapsed_ms":748}
{"ts":"...","event":"parallel_result","index":1,"statusCode":200,"elapsed_ms":1003}
{"ts":"...","event":"parallel_done","total":3,"success":3,"elapsed_ms":1003}
{"ts":"...","event":"poll_round","round":1,"ready":1,"total":3,"elapsed_ms":1500}
{"ts":"...","event":"poll_round","round":2,"ready":3,"total":3,"elapsed_ms":2000}
{"ts":"...","event":"poll_done","ready":3,"total":3,"elapsed_ms":2000,"timed_out":0}
```

### Thread-safety logowania

Handlery async wywołują `logFile` bezpośrednio (wcześniej robiło to tylko orch.js). Node.js jest single-threaded — `Promise.all` nie powoduje prawdziwej równoległości na poziomie JS. Wywołania `logFile` z różnych Promise'ów są interleaved, ale zawsze serializowane przez event loop. `fs.appendFileSync` gwarantuje atomowe dopisanie linii NDJSON.

---

## Zmiany w systemPrompt.md

Do system promptu z BL-16 dodana jest **jedna nowa sekcja** po "Call one tool at a time":

```markdown
### 2. Create a plan — FIRST tool call is `plan_mission`

Before doing anything else, call `plan_mission` with:
- `goal` — one sentence describing the mission objective
- `steps` — ordered list (3–6 steps) with `id`, `desc`, `status: "pending"`, `dependsOn`, `parallel`
- `unknowns` — what you don't know yet and will discover

**Do NOT call hub_call, parallel_hub_calls, http_call, or any data-fetching tool before plan_mission.**

The plan is saved to disk immediately and is visible in every subsequent turn. Keep it updated via `plan_status_updates` in your JSON schema response. Add new steps via `new_plan_steps` when genuinely unexpected work is discovered.

### 3a. Identify parallel phases before acting

Some missions have time constraints that require parallel execution. Before calling tools,
classify each operation:

- **Sequential** — must wait for a previous result (e.g. you need a jobId before polling it)
- **Parallel** — independent, can be fired simultaneously

Use `parallel_hub_calls` when you have 2+ independent hub actions to queue at once.
Use `poll_hub_results` to wait for all async results simultaneously — never poll jobIds one by one.

**When to use async tools:**
- Use `hub_call` for single synchronous interactions (always prefer this for simple cases)
- Use `parallel_hub_calls` only when you have confirmed independent calls AND time pressure
- Use `poll_hub_results` only after receiving jobIds from an async queue operation

**Artifact relevance for async results:**
- Each call in `parallel_hub_calls` and each jobId in `poll_hub_results` creates its own artifact
- Set relevance individually — HIGH for data you need in future turns, LOW for one-use confirmations
- Examples: weather forecast → HIGH, start confirmation → LOW, turbine specs → HIGH
- Check `elapsedMs` in tool results — factor remaining time into your plan
- If body shows _truncated: true, full data is in the artifact; it will appear in next turn's
  last_turn_artifacts. Promote to HIGH to keep it available beyond that turn.

**Typical async pattern:**
1. `hub_call({action:"start"})` — sequential, must be first
2. `parallel_hub_calls([...])` — queue all independent async jobs at once
3. `poll_hub_results({jobIds:[...], ...})` — wait for all results simultaneously
4. Analyze → compute → `hub_call({action:"config", ...})`
5. `hub_call({action:"done"})` — verify
```

---

## Zmiany w config.js

Cztery nowe parametry:

```javascript
export const POLL_TIMEOUT_MS = getInt("POLL_TIMEOUT_MS", 30000);
export const POLL_INTERVAL_MS = getInt("POLL_INTERVAL_MS", 500);
export const MAX_PARALLEL_CALLS = getInt("MAX_PARALLEL_CALLS", 10);
export const MAX_PARALLEL_RESULT_CHARS = getInt("MAX_PARALLEL_RESULT_CHARS", 3000);
```

### Kompletna lista zmiennych .env dla BL-17

```env
# Hub
HUB_API_KEY=
HUB_ENDPOINT=https://hub.ag3nts.org/verify
MISSION_NAME=windpower

# LLM
OPENROUTER_API_KEY=
OPENROUTER_APP_NAME=Tezeusz v2.0a
OPENROUTER_ENDPOINT=https://openrouter.ai/api/v1/chat/completions
MODEL_TEZEUSZ=

# Limity sesji
MAX_TOKENS_OUTPUT=2000
MAX_STEPS_PER_SESSION=25
MAX_TOOL_CALLS_PER_TURN=10

# Błędy i retry
BACKOFF_SECONDS=5
MAX_LLM_RETRIES=3

# Workspace
RESUME_SESSION=false
LOOP_DEFINITION=5
CONTEXT_CLEANER_WORKING=false
KEEP_ARTIFACT_ALIVE=5

# Ochrona tokenów
MAX_TOOL_RESULT_CHARS=20000
MAX_ARTIFACT_FIELD_CHARS=10000
MAX_PARALLEL_RESULT_CHARS=3000

# Async
POLL_TIMEOUT_MS=30000
POLL_INTERVAL_MS=500
MAX_PARALLEL_CALLS=10
```

---

## Wewnętrzne utilities w handlers.js

Dwie nieeksportowane funkcje używane przez handlery async. Obie definiowane na poziomie modułu.

### `sleep`

```javascript
// Używana przez poll_hub_results — nie eksportowana (orch.js ma własną kopię)
const sleep = ms => new Promise(r => setTimeout(r, ms));
```

### `hubFetch`

Oba handlery async korzystają ze współdzielonej, nieeksportowanej funkcji `hubFetch`. Nie zapisuje artefaktów — służy wyłącznie do wykonania HTTP i zwrotu surowej odpowiedzi. `interceptAttachment` **nie** jest wywoływana w `hubFetch` — wołana jest sekwencyjnie w pętli zapisu artefaktów każdego handlera, co eliminuje ryzyko kolizji nazw plików przy równoległych wywołaniach.

```javascript
// Wewnętrzna — nie eksportowana, używana przez handlery async w handlers.js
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
```

`interceptAttachment` (przechwyt Base64) pozostaje wyłącznie w `hubCallHandler` — async handlery pracują na surowych odpowiedziach. Jeśli asynchroniczna odpowiedź HUBa może zawierać Base64, należy obsłużyć to osobno przez `hub_call` z konkretnym jobId.

---

## Migracja z BL-16 — konkretne elementy do skopiowania

Poniżej lista **dokładnych nazw** eksportów i symboli, które należy przenieść z BL-16 do odpowiednich plików BL-17. Źródło: dostęp read do plików BL-16.

### `src/tools/tools.js` (BL-17) ← z BL-16

| Symbol | Źródło BL-16 | Uwagi |
|---|---|---|
| `hubToolDefinition` | `src/tools/tools.js` | Kopiuj bez zmian |
| `httpCallDefinition` | `src/tools/tools16.js` | Kopiuj bez zmian |
| `computeHashDefinition` | `src/tools/tools24.js` | Kopiuj bez zmian |
| `planMissionDefinition` | — | NOWE (z tej koncepcji) |
| `parallelHubCallsDefinition` | — | NOWE (z tej koncepcji) |
| `pollHubResultsDefinition` | — | NOWE (z tej koncepcji) |

### `src/tools/handlers.js` (BL-17) ← z BL-16

| Symbol | Źródło BL-16 | Uwagi |
|---|---|---|
| `TRANSIENT_CODES` | `src/tools/handlers.js` | `[429, 500, 502, 503, 504]` |
| `FATAL_CODES` | `src/tools/handlers.js` | `[401]` |
| `interceptAttachment` | `src/tools/handlers.js` | `async function` — kopiuj bez zmian |
| `hubCallHandler` | `src/tools/handlers.js` | Kopiuj bez zmian |
| `httpCallHandler` | `src/tools/handlers16.js` | Kopiuj bez zmian (cheerio, cookies, redirect) |
| `computeHashHandler` | `src/tools/handlers24.js` | Kopiuj bez zmian |
| `planMissionHandler` | — | NOWE (z tej koncepcji) — wymaga `import fs from "fs/promises"` |
| `parallelHubCallsHandler` | — | NOWE (z tej koncepcji) |
| `pollHubResultsHandler` | — | NOWE (z tej koncepcji) |
| `hubFetch` | — | NOWE wewnętrzna (z tej koncepcji) |
| `sleep` | — | NOWE wewnętrzna `const sleep = ms => new Promise(r => setTimeout(r, ms))` |

**Importy na górze `handlers.js`:**
```javascript
import fs from "fs/promises";
import path from "path";
import { HUB_API_KEY, HUB_ENDPOINT, MISSION_NAME,
         POLL_TIMEOUT_MS, POLL_INTERVAL_MS,
         MAX_PARALLEL_CALLS, MAX_PARALLEL_RESULT_CHARS } from "../config.js";
import { appendArtifact } from "../helpers/artifacts.js";
import { logParallelStart, logParallelResult, logParallelDone,
         logPollRound, logPollDone } from "../helpers/logger.js";
```

### `src/helpers/logger.js` (BL-17) ← z BL-16

| Symbol | Źródło BL-16 | Uwagi |
|---|---|---|
| `c` (color map) | `src/helpers/logger.js` | Wewnętrzny obiekt — kopiuj |
| `RUN_TS` | `src/helpers/logger.js` | Wewnętrzna stała — kopiuj |
| `ts()` | `src/helpers/logger.js` | Wewnętrzna funkcja — kopiuj |
| `fmt()` | `src/helpers/logger.js` | Wewnętrzna funkcja — kopiuj |
| `logInfo` | `src/helpers/logger.js` | Eksport — kopiuj |
| `logWarn` | `src/helpers/logger.js` | Eksport — kopiuj |
| `logError` | `src/helpers/logger.js` | Eksport — kopiuj |
| `logSuccess` | `src/helpers/logger.js` | Eksport — kopiuj |
| `logTurn` | `src/helpers/logger.js` | Eksport — kopiuj |
| `logTool` | `src/helpers/logger.js` | Eksport — kopiuj |
| `logFile` | `src/helpers/logger.js` | Eksport — kopiuj |
| `logParallelStart` | — | NOWE (z tej koncepcji) |
| `logParallelResult` | — | NOWE (z tej koncepcji) |
| `logParallelDone` | — | NOWE (z tej koncepcji) |
| `logPollRound` | — | NOWE (z tej koncepcji) |
| `logPollDone` | — | NOWE (z tej koncepcji) |

### `src/config.js` (BL-17) ← z BL-16

Kopiuj **wszystkie** istniejące eksporty z `BL-16/src/config.js` bez zmian, dodając na końcu:

```javascript
// Async — nowe w BL-17
export const POLL_TIMEOUT_MS = getInt("POLL_TIMEOUT_MS", 30000);
export const POLL_INTERVAL_MS = getInt("POLL_INTERVAL_MS", 500);
export const MAX_PARALLEL_CALLS = getInt("MAX_PARALLEL_CALLS", 10);
export const MAX_PARALLEL_RESULT_CHARS = getInt("MAX_PARALLEL_RESULT_CHARS", 3000);
```

**Uwaga:** BL-16 config zawiera `GROQ_API_KEY`, `GROQ_TRANSCRIPTION_ENDPOINT`, `GROQ_TRANSCRIPTION_MODEL` — pozostaw je w BL-17 (wymagane przez `handlersMedia.js` gdy aktywny).

### `src/helpers/startup.js` (BL-17) ← z BL-16

Kopiuj całość z `BL-16/src/helpers/startup.js` (eksporty: `startupProcedure`, `LLM_call_turn`, `tool_call_turn`, `consecutiveNoProgress`, `incrementLLMTurn`, `incrementToolTurn`, `incrementNoProgress`, `resetNoProgress`), a następnie dodaj nową funkcję `getPlanMandate` — patrz sekcja "Zmiany w startup.js i app.js".

---

## Układ katalogów BL-17

```
BL-17/
├── app.js                        # identyczny z BL-16
├── package.json                  # identyczny z BL-16
├── .env
├── Koncepcja.md
│
├── src/
│   ├── orch.js                   # identyczny z BL-16
│   ├── chatCall.js               # identyczny z BL-16
│   ├── promptBuilder.js          # identyczny z BL-16
│   ├── config.js                 # BL-16 + 4 nowe zmienne
│   │
│   ├── tools/
│   │   ├── tools.js              # NOWY: 6 narzędzi stałych
│   │   ├── handlers.js           # NOWY: 6 handlerów + hubFetch + sleep wewnętrzne
│   │   ├── toolIndex.js          # uproszczony: import stałych + komentarz dla misyjnych
│   │   ├── toolsMedia.js         # OPCJONALNE: decode_media, transcribe_audio
│   │   └── handlersMedia.js      # OPCJONALNE
│   │
│   └── helpers/
│       ├── helpers.js            # identyczny z BL-16
│       ├── artifacts.js          # identyczny z BL-16
│       ├── contextCleaner.js     # identyczny z BL-16
│       ├── degradeRelevance.js   # identyczny z BL-16
│       ├── tokenCount.js         # identyczny z BL-16
│       ├── validateSchema.js     # identyczny z BL-16
│       ├── logger.js             # BL-16 + 5 nowych funkcji logowania async
│       ├── hello.js              # identyczny z BL-16
│       ├── shutdown.js           # identyczny z BL-16
│       └── startup.js            # BL-16 + getPlanMandate()
│
├── prompts/
│   └── systemPrompt.md           # BL-16 + sekcja "Async Phase Planning"
│
├── workspace/                    # generowane w runtime
│   ├── mission-plan.json
│   ├── mission-artifact.json
│   ├── artifact-relevance.json
│   ├── artifact-summary.json
│   ├── logs/
│   └── arch/
│
└── zadania/
    └── zadanie.md
```

---

## Modele mentalne dla agenta (sekcja w systemPrompt.md)

| Sytuacja | Narzędzie |
|---|---|
| Jedno zapytanie do hubu | `hub_call` |
| 2+ niezależnych zapytań, jest presja czasu | `parallel_hub_calls` |
| Mam N jobId, chcę poczekać na wyniki | `poll_hub_results` |
| Zewnętrzny serwis HTTP (nie hub) | `http_call` |
| Hasz MD5/SHA1/SHA256 | `compute_hash` |
| Pierwsza akcja sesji | `plan_mission` — zawsze, bez wyjątków |
| body w tool result ma _truncated: true | Dane pełne w artefakcie — pojawią się w last_turn_artifacts następnej tury; ustaw HIGH by mieć je w kolejnych |

---

## Zmiany w startup.js i app.js (Opcja C — wymuszenie planu)

### Cel

Jeśli `mission-plan.json` jest pusty (nowa sesja), do treści zadania przekazywanej do `run()` dołączany jest mandat tekstowy. Agent widzi go jako część treści misji — silniejszy sygnał niż instrukcja w system prompcie.

### `src/helpers/startup.js` — nowa funkcja `getPlanMandate`

Dodaj po `startupProcedure` (pozostałe eksporty bez zmian):

```javascript
export async function getPlanMandate() {
  try {
    const raw = await fs.readFile(path.join(WORKSPACE, "mission-plan.json"), "utf-8");
    const plan = JSON.parse(raw);
    const isEmpty = !plan.steps || plan.steps.length === 0;
    if (!isEmpty) return "";
    return (
      "\n\n[SYSTEM MANDATE] Your mission plan is empty. " +
      "Your VERY FIRST tool call MUST be `plan_mission`. " +
      "Document: goal, ordered steps with dependencies, which steps can run in parallel. " +
      "Do NOT call hub_call, parallel_hub_calls, http_call, or any other tool before plan_mission.\n\n"
    );
  } catch {
    return "";
  }
}
```

**Logika:** plan jest pusty gdy `steps` nie istnieje lub ma 0 elementów. `RESUME_SESSION=true` oznacza, że plan z poprzedniej sesji istnieje → mandat nie jest dołączany.

### `app.js` — minimalna zmiana

```javascript
// Dodaj import:
import { startupProcedure, getPlanMandate } from "./src/helpers/startup.js";

// Przed wywołaniem run():
await startupProcedure();
const planMandate = await getPlanMandate();
await run(planMandate + task);  // task = treść zadanie.md lub inna zmienna z misją
```

**Uwaga:** Dokładna struktura `app.js` BL-16 nie była analizowana w tej koncepcji — przy generowaniu kodu odczytaj `BL-16/app.js` i zastosuj powyższe dwie zmiany (import + prepend).

---

## Lekcje z BL-16 obowiązujące w BL-17

Wszystkie lekcje z CLAUDE.md BL-16 pozostają w mocy. Nowe:

- `parallel_hub_calls` zwraca wyniki w kolejności wywołań (`index`), nie kolejności zakończenia — nie zakładaj że szybszy request jest pierwszy w tablicy
- Artefakty w BL-17 są osobne per wynik — tabela relevance rośnie szybciej niż w BL-16 (N artefaktów z jednego tool call zamiast 1). `degradeRelevance` i `contextCleaner` ograniczają wzrost w czasie.
- Logi `[POLL] Round N` w terminalu pokazują rzeczywisty postęp odpytywania — użyj ich do tuningu `intervalMs`
- `hubFetch` nie robi `interceptAttachment` — obsługa Base64 odbywa się sekwencyjnie w pętli zapisu artefaktów każdego async handlera (po `Promise.all`), co eliminuje ryzyko kolizji nazw plików przy równoległych wywołaniach
- `plan_mission` musi być pierwszym tool callem — mandat w treści zadania (Opcja C) wzmacnia instrukcję z system promptu; agent widzi go jako wymóg misji, nie meta-regułę
- W BL-16 agent często ustawiał MID dla ważnych artefaktów — w BL-17 każdy artefakt async jest osobny, co ułatwia granularne decyzje relevance; system prompt musi to wyraźnie komunikować
