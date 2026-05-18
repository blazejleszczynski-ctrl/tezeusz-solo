# Tezeusz Solo v2.0a — readmeEx

Program ogólnego przeznaczenia. Agent AI realizuje dowolne misje — synchroniczne i asynchroniczne — przez pętlę tur. Nowe względem v1.0 (BL-16): równoległe wywołania HTTP (`parallel_hub_calls`, `poll_hub_results`), obowiązkowy plan misji jako pierwsze narzędzie (`plan_mission`), przechwyt Base64 w wynikach async.

---

## 2026-05-17 — Punkt wejścia

### app.js
- Cel: inicjalizacja środowiska i uruchomienie pętli agenta.
- Wejście: plik `zadania/zadanie.md` (misja); zmienne `.env`.
- Wyjście: status zakończenia przekazany do `shutdown()`.
- Funkcje: wczytuje zadanie, zastępuje placeholder `HUB_API_KEY`, wywołuje `startupProcedure()`, pobiera `getPlanMandate()` i dołącza go do treści zadania, uruchamia `run(task)`, obsługuje `SIGINT` i niewyłapane wyjątki.
- Uwaga: `planMandate` jest pusty gdy plan już istnieje (`RESUME_SESSION=true`) — agent nie dostaje redundantnego mandatu.

---

## 2026-05-17 — Konfiguracja

### src/config.js
- Cel: centralny punkt wczytywania i eksportu parametrów z `.env`.
- Wejście: zmienne środowiskowe.
- Wyjście: stałe importowane przez wszystkie moduły.
- Kluczowe stałe:
  - `HUB_API_KEY`, `HUB_ENDPOINT`, `MISSION_NAME` — identyfikacja misji
  - `OPENROUTER_API_KEY`, `MODEL_TEZEUSZ` — dostęp do LLM
  - `GROQ_API_KEY`, `GROQ_TRANSCRIPTION_*` — Groq (opcjonalne, dla `handlersMedia.js`)
  - `MAX_TOOL_CALLS_PER_TURN`, `MAX_TOOL_RESULT_CHARS`, `MAX_ARTIFACT_FIELD_CHARS` — ochrona tokenów
  - `RESUME_SESSION`, `LOOP_DEFINITION`, `KEEP_ARTIFACT_ALIVE` — zarządzanie sesją
  - `POLL_TIMEOUT_MS`, `POLL_INTERVAL_MS`, `MAX_PARALLEL_CALLS`, `MAX_PARALLEL_RESULT_CHARS` — **NOWE v2.0a**: kontrola async

---

## 2026-05-17 — Narzędzia (tools)

### src/tools/tools.js
- Cel: definicje wszystkich 6 stałych narzędzi agenta (schematy JSON dla LLM).
- Eksporty:
  - `hubToolDefinition` — `hub_call`: pojedyncze synchroniczne wywołanie hubu z auto-auth
  - `httpCallDefinition` — `http_call`: zewnętrzne serwisy HTTP (nie hub); obsługuje JSON, form-urlencoded, HTML
  - `computeHashDefinition` — `compute_hash`: hasz MD5/SHA1/SHA256 stringa
  - `planMissionDefinition` — `plan_mission` **NOWE**: zapis planu misji; wymagany jako pierwsze tool call
  - `parallelHubCallsDefinition` — `parallel_hub_calls` **NOWE**: N niezależnych wywołań hubu przez `Promise.all()`
  - `pollHubResultsDefinition` — `poll_hub_results` **NOWE**: polling N jobId równolegle do timeout

### src/tools/handlers.js
- Cel: implementacja wszystkich 6 handlerów + wewnętrzne utility.
- Wejście: `(args, currentTurn)` dla każdego handlera.
- Wyjście: `{ artifactId, ... }` — każdy handler zapisuje własny artefakt i zwraca jego ID.

**Wewnętrzne utility (nieeksportowane):**
- `sleep(ms)` — `Promise`-based delay; używana przez `pollHubResultsHandler`
- `interceptAttachment(body)` — jeśli `body.attachment` istnieje, zapisuje Base64 do pliku tymczasowego i zastępuje go referencją; wywoływana sekwencyjnie po `Promise.all()` (nigdy wewnątrz `hubFetch`) aby uniknąć kolizji timestampów nazw plików
- `hubFetch(answer, taskOverride)` — surowe HTTP do hubu; rzuca `FATAL_AUTH` przy 401; wszystkie inne kody zwraca normalnie; używana przez oba async handlery

**Klasyfikacja błędów hubu:**
| Kod | Klasa | Reakcja |
|---|---|---|
| 401 | FATAL | rzut wyjątku → shutdown |
| 429, 500–504 | TRANSIENT | `hub_call` retry; async → wynik z błędem |
| wszystko inne | DOMAIN | pełne ciało do agenta jako wynik |

**Handlery:**
- `hubCallHandler` — sekwencyjny call hubu z auto-retry dla TRANSIENT; `interceptAttachment` po odpowiedzi
- `httpCallHandler` — zewnętrzne HTTP; cookie jar per hostname; ręczne redirect-following (zachowanie `Set-Cookie` na każdym hopie); HTML → cheerio (tekst, formInputs, links, tables); 401/403 = FATAL
- `computeHashHandler` — `crypto.createHash`; relevance MID
- `planMissionHandler` — zapisuje plan do `workspace/mission-plan.json` bezpośrednio (nie przez schema response); relevance HIGH
- `parallelHubCallsHandler` — `Promise.all()` na N wywołań `hubFetch`; sekwencyjny zapis N osobnych artefaktów; truncacja body w tool result jeśli > `MAX_PARALLEL_RESULT_CHARS` (artefakt zawsze pełny)
- `pollHubResultsHandler` — pętla polling z `sleep(interval)`; artefakty tylko dla gotowych wyników (nie dla rund "not ready"); "gotowy" = status ≠ 202 AND `body[notReadyField]` ∉ `notReadyValues`; 4xx traktowane jako gotowe

### src/tools/toolIndex.js
- Cel: scalenie stałych narzędzi w tablicę i mapę dla `orch.js`.
- Eksporty: `toolDefinitions[]` (array dla API LLM), `toolHandlers{}` (mapa nazwa→funkcja).
- Uwaga: zawiera zakomentowane importy opcjonalnych narzędzi misyjnych (`toolsMedia.js`, `handlersMedia.js`).

---

## 2026-05-17 — Orchestrator

### src/orch.js
- Cel: główna pętla agenta — tury LLM aż do zakończenia misji.
- Wejście: `task` (treść misji, w tym ewentualny `planMandate`).
- Wyjście: status `"completed"` | `"error"` | `"max_steps_reached"` | `"looped"`.
- Przepływ jednej tury:
  1. `degradeRelevance()` — MID → LOW po `KEEP_ARTIFACT_ALIVE` turach
  2. `contextCleaner()` — usuwa LOW z dysku (gdy `CONTEXT_CLEANER_WORKING=true`)
  3. Odczyt `mission-plan.json`, `artifact-relevance.json`, `artifact-summary.json`
  4. `buildPrompt()` — system prompt + task + plan + artefakty HIGH/MID/last_turn
  5. Wewnętrzna pętla tool calls: LLM → tool call? → wykonaj → dodaj wynik → wróć do LLM
  6. Po przekroczeniu `MAX_TOOL_CALLS_PER_TURN`: wywołanie bez narzędzi → wymuś JSON schema
  7. Walidacja JSON schema response (`validateSchema`)
  8. `processResponse()` — zapis notatki LLM, aktualizacja planu, relevance, summary
  9. Guardrails: `mission_completed`, `MAX_STEPS_PER_SESSION`, `consecutiveNoProgress`

### src/chatCall.js
- Cel: wywołanie LLM przez OpenRouter API.
- Wejście: `{ messages, tools }`.
- Wyjście: surowa odpowiedź OpenRouter.
- Obsługa: retry z exponential backoff dla TRANSIENT (429, 500-504); FATAL dla 400/401/403; zliczanie tokenów przez `addTokens()`.
- Uwaga: `response_format: json_object` wyłączony dla modeli Anthropic (mają inne API).

### src/promptBuilder.js
- Cel: kompozycja wiadomości dla LLM.
- Eksport: `buildPrompt({ systemPrompt, task, plan, relevanceTable, midSummaries, highArtifacts, lastTurnArtifacts })`.
- Struktura messages: `system` → `user<task>` → `user<session_context>` (jeśli resume) → `user<plan>` → `user<artifact_relevance>` → `user<artifact_summaries>` → `user<artifacts_high>` → `user<last_turn_artifacts>`.
- Długie pola są przycinane przez `truncateLargeFields()` do `MAX_ARTIFACT_FIELD_CHARS`.
- Modele Anthropic: cache_control ephemeral na system i task.

---

## 2026-05-17 — Helpery

### src/helpers/startup.js
- Cel: inicjalizacja workspace i zarządzanie sesjami.
- Eksporty:
  - `startupProcedure()` — tworzy workspace, archiwizuje poprzednie pliki do `arch/<n>/`, inicjalizuje JSON-y; przy `RESUME_SESSION=true` przywraca `LLM_call_turn`
  - `getPlanMandate()` — **NOWE v2.0a**: odczytuje `mission-plan.json`; jeśli `steps` jest puste → zwraca string mandatu; jeśli plan istnieje → zwraca `""`
  - Liczniki mutable: `LLM_call_turn`, `tool_call_turn`, `consecutiveNoProgress` + incrementery/reset

### src/helpers/artifacts.js
- Cel: CRUD artefaktów na dysku.
- Pliki: `workspace/mission-artifact.json` (pełne dane), `workspace/artifact-relevance.json` (tabela relevance).
- Eksporty:
  - `appendArtifact(artifact)` → `artifactId` (`art-N` przez liczenie wpisów)
  - `filterByRelevance(relevance)` → artefakty o danej relevance
  - `getLastTurnArtifacts(turn)` → artefakty z ostatniej tury (do `last_turn_artifacts` w prompcie)

### src/helpers/helpers.js
- Cel: przetwarzanie odpowiedzi schema agenta.
- Eksport: `processResponse(response, currentTurn)` — wywołuje sekwencyjnie:
  - `saveLlmNote()` — zapis `llm_note` jako artefakt typu `llm_note`
  - `updatePlan()` — aktualizacja statusów kroków i dodawanie nowych kroków do `mission-plan.json`
  - `updateRelevance()` — apply `new_artifacts_relevance` i `update_relevance` do tabeli relevance
  - `saveSummary()` — zapis `artifact_summary` do `artifact-summary.json`

### src/helpers/degradeRelevance.js
- Cel: automatyczne starzenie artefaktów MID.
- Logika: jeśli `LLM_call_turn - entry.update_turn > KEEP_ARTIFACT_ALIVE` → MID staje się LOW.
- Wywoływana na początku każdej tury przez `orch.js`.

### src/helpers/contextCleaner.js
- Cel: usuwanie LOW artefaktów z dysku (gdy `CONTEXT_CLEANER_WORKING=true`).
- Wywoływana po `degradeRelevance()` każdej tury; brak działania gdy flaga wyłączona.

### src/helpers/logger.js
- Cel: ujednolicone logowanie do terminala (ANSI) i pliku NDJSON.
- Eksporty core: `logInfo`, `logWarn`, `logError`, `logSuccess`, `logTurn`, `logTool`, `logFile`.
- **NOWE v2.0a** — eksporty async:
  - `logParallelStart(toolName, count)` — `[PARALLEL] starting N calls`
  - `logParallelResult(index, statusCode, elapsedMs)` — `[PARALLEL] [N] ✓/✗ status (Xms)`
  - `logParallelDone(total, successCount, elapsedMs)` — `[PARALLEL] Done: N/M ok in Xms`
  - `logPollRound(round, readyCount, totalCount, elapsedMs)` — `[POLL] Round N: R/T ready`
  - `logPollDone(readyCount, totalCount, elapsedMs, timedOutCount)` — `[POLL] complete/timed out`
- Plik logu: `workspace/logs/run-<ISO-timestamp>.log` (NDJSON, jeden rekord na linię).

### src/helpers/validateSchema.js
- Cel: walidacja JSON schema response agenta.
- Eksport: `validateSchema(raw)` → `{ valid, parsed }` lub `{ valid: false, message }`.
- Schama: `is_progress`, `mission_completed`, `artifact_summary`, `llm_note`, `new_artifacts_relevance`, `update_relevance`, `plan_status_updates`, `new_plan_steps`.
- Uzupełnia domyślne puste tablice dla pominętych opcjonalnych pól.

### src/helpers/tokenCount.js
- Cel: akumulacja zużycia tokenów w pamięci.
- Eksporty: `addTokens({ input, output, cached })`, `getTokenSummary()` → `{ total, input, output, cached, cachedPercent }`.
- Wywoływany przez `chatCall.js` po każdym sukcesie LLM; podsumowanie przez `shutdown()`.

### src/helpers/shutdown.js
- Cel: kontrolowane zakończenie — wyświetla podsumowanie tokenów i status misji.

### src/helpers/hello.js
- Cel: banner startowy w terminalu — nazwa agenta, model, misja, podgląd zadania.

---

## 2026-05-17 — System prompt i workspace

### prompts/systemPrompt.md
- Cel: meta-instrukcja agenta (jak pracować, nie co zrobić).
- Kluczowe sekcje:
  - Format odpowiedzi: obowiązkowy JSON schema w każdej wiadomości
  - **Sekcja 2** — `plan_mission` jako pierwsze tool call; zakaz działania przed planem
  - **Sekcja 3** — call one tool at a time
  - **Sekcja 3a NOWE** — identyfikacja faz równoległych; kiedy używać `parallel_hub_calls` vs `poll_hub_results`; wzorzec async (start → parallel queue → poll → compute → done)
  - Tabela quick reference narzędzi (plan_mission zawsze pierwsze)
  - Reguły relevance (HIGH/MID/LOW) z przykładami dla artefaktów async

### workspace/ (generowane runtime)
- `mission-plan.json` — plan misji; inicjalizowany jako `{}`, wypełniany przez `plan_mission` handler
- `mission-artifact.json` — tablica wszystkich artefaktów sesji
- `artifact-relevance.json` — tabela `[artifactId, relevance, update_turn]`
- `artifact-summary.json` — tabela `[artifactId, artifact_summary]`
- `logs/run-<ts>.log` — NDJSON log bieżącej sesji
- `arch/<n>/` — archiwa poprzednich sesji

---

## Workflow — sekwencja uruchomienia

```
node app.js
    │
    ├── readFileSync("zadania/zadanie.md")  → task
    ├── startupProcedure()                 → archiwum workspace, inicjalizacja JSON
    ├── getPlanMandate()                   → "" lub "[SYSTEM MANDATE] ..."
    ├── hello(planMandate + task)          → banner w terminalu
    │
    └── run(planMandate + task)
            │
            └── while(true)  [tura N]
                    │
                    ├── degradeRelevance()           MID → LOW po KEEP_ARTIFACT_ALIVE
                    ├── contextCleaner()             usuń LOW z dysku (opcjonalnie)
                    ├── readJson(plan, relevance, summary)
                    ├── buildPrompt(...)             system+task+plan+artifacts
                    │
                    └── while(true)  [tool call loop]
                            │
                            ├── chatCall({ messages, tools })
                            │       └── [finish_reason: tool_calls]
                            │               │
                            │               ├── executeTool(hub_call)     → artifact
                            │               ├── executeTool(plan_mission) → mission-plan.json + artifact
                            │               ├── executeTool(parallel_hub_calls)
                            │               │       └── Promise.all(hubFetch×N)
                            │               │               └── seq: interceptAttachment × N
                            │               │               └── seq: appendArtifact × N
                            │               ├── executeTool(poll_hub_results)
                            │               │       └── while(pending) { Promise.all(hubFetch×N) + sleep }
                            │               │               └── seq: interceptAttachment × ready
                            │               │               └── seq: appendArtifact × ready
                            │               └── [limit → wymuś JSON bez tools]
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

## Diagram zależności

```mermaid
flowchart TD
    A[app.js] --> B[src/orch.js]
    A --> C[src/helpers/startup.js]
    A --> D[src/helpers/hello.js]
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
    O --> P[src/helpers/logger.js]
    O --> Q[src/config.js]

    I --> J
    C --> Q
    F --> Q
    G --> Q
    K --> C

    O -->|hubFetch| HUB((HUB API))
    O -->|fetch| EXT((Zewnętrzny HTTP))
    F -->|fetch| LLM((OpenRouter LLM))

    J --> WA[(workspace/mission-artifact.json)]
    J --> WR[(workspace/artifact-relevance.json)]
    I --> WP[(workspace/mission-plan.json)]
    I --> WS[(workspace/artifact-summary.json)]
    P --> WL[(workspace/logs/)]
```

---

## Konfiguracja między misjami

Zmień wyłącznie:
1. `.env` → `MISSION_NAME`, `POLL_TIMEOUT_MS`, `POLL_INTERVAL_MS`, `MAX_PARALLEL_CALLS`
2. `zadania/zadanie.md` → treść misji
3. (opcjonalnie) `src/tools/toolIndex.js` → odkomentuj `toolsMedia.js` / dodaj misyjne narzędzia

Pliki core (`orch.js`, `chatCall.js`, `promptBuilder.js`, `helpers/*`) pozostają niezmienione.

---

## PÓŹNIEJSZE MODYFIKACJE

> **INSTRUKCJA DLA AGENTA:** Każda zmiana w kodzie BL-17 MUSI być odnotowana w tej sekcji.
> Dopisuj nowe wpisy na końcu (append), nie edytuj poprzednich.
>
> Format wpisu:
> ```
> ### YYYY-MM-DD — <krótki tytuł zmiany>
> - Plik(i): `ścieżka/do/pliku.js`
> - Co zmieniono: jedno zdanie — konkretna zmiana, nie "poprawka"
> - Dlaczego: uzasadnienie (bug, nowe wymaganie, optymalizacja)
> ```

<!-- Wpisy modyfikacji poniżej tej linii -->

### 2026-05-17 — eliminacja duplikacji HIGH artefaktów w lastTurnArtifacts
- Plik(i): `src/orch.js`, `src/tools/handlersMisja.js`
- Co zmieniono: `lastTurnArtifacts` wyklucza teraz zarówno LOW jak i HIGH artefakty (HIGH są już w `<artifacts_high>`, LOW są niepotrzebne); domyślna relevancja `fetch_notes` zmieniona z HIGH na MID
- Dlaczego: artefakt HIGH pojawiał się dwukrotnie w tym samym prompcie — raz w pełni w `<artifacts_high>`, raz skrócony w `<last_turn_artifacts>`; duże pliki ZIP trafiałyby do kontekstu bez ograniczeń

### 2026-05-17 — narzędzie misyjne fetch_notes (zadanie 19: filesystem)
- Plik(i): `src/tools/toolsMisja.js`, `src/tools/handlersMisja.js`, `src/tools/toolIndex.js`
- Co zmieniono: dodano narzędzie `fetch_notes` pobierające ZIP z notatkami, wypakowujące pliki do `workspace/notes/` i zwracające ich treść jako artefakt HIGH
- Dlaczego: `http_call` nie obsługuje binarnych archiwów ZIP; zadanie 19 wymaga pobrania i analizy notatek Natana

### 2026-05-17 — ograniczenie rozrostu kontekstu LLM
- Plik(i): `src/config.js`, `src/promptBuilder.js`, `src/orch.js`
- Co zmieniono: (1) `lastTurnArtifacts` — każdy artefakt z poprzedniej tury obcinany do 2000 znaków payloadu (`capArtifact`) zamiast przesyłania pełnych danych; (2) artefakty LOW wykluczone z `lastTurnArtifacts` i z tabeli relevance wysyłanej do LLM; (3) sliding window w inner loop — trzyma ostatnie `TOOL_CALL_WINDOW=8` par wywołań, usuwa starsze
- Dlaczego: input tokeny urosły do 25 000 — prognoza pogody (84 wiersze JSON) i 22 artefakty z tury 1 były wysyłane w całości do każdej kolejnej tury

### 2026-05-17 — hub_call answer: object → oneOf [object, array] dla batch mode
- Plik(i): `src/tools/tools.js`
- Co zmieniono: schemat `answer` w `hubToolDefinition` zmieniony z `type: "object"` na `oneOf: [object, array]` — LLM może teraz przekazać tablicę akcji bezpośrednio jako `answer` dla batch mode
- Dlaczego: agent nie mógł wysłać poprawnego batcha bo schemat wymuszał obiekt; LLM stosuje się do schematu i zamiast `answer: [...]` opakowywał tablicę w obiekt który serwer odrzucał (400, failed_index: 0)

### 2026-05-17 — fetch_notes zastąpiony przez download_binary + extract_zip
- Plik(i): `src/tools/toolsMisja.js`, `src/tools/handlersMisja.js`, `src/tools/toolIndex.js`, `prompts/systemPrompt.md`, `src/tools/handlers.js`
- Co zmieniono: monolityczne `fetch_notes` rozdzielone na dwa generyczne narzędzia: `download_binary` (pobiera dowolny plik binarny do `workspace/downloads/`, zwraca `filePath`) i `extract_zip` (rozpakowuje ZIP ze ścieżki lokalnej, zwraca treść plików HIGH); guardrail w `httpCallHandler` zaktualizowany na nowe nazwy; tabela quick reference w system prompcie zaktualizowana
- Dlaczego: lepszy separation of concerns, wielokrotnego użytku dla dowolnych binarnych zasobów

### 2026-05-17 — naprawa formatu toolsMisja.js: input_schema → parameters
- Plik(i): `src/tools/toolsMisja.js`
- Co zmieniono: `fetchNotesDefinition` przepisany z formatu Anthropic (`input_schema`, brak `type:"function"`) na format OpenAI (`type:"function"`, `function:{name,description,parameters}`) zgodny z resztą narzędzi w `tools.js`
- Dlaczego: OpenRouter odrzucał niezgodny format — `fetch_notes` było niewidoczne dla LLM przez cały czas; to był root cause całego problemu

### 2026-05-17 — guardrail binarny w httpCallHandler
- Plik(i): `src/tools/handlers.js`
- Co zmieniono: `httpCallHandler` wykrywa binarne content-type (ZIP/octet-stream/PDF/image) i zamiast śmieciowego `body.raw` zwraca artifact z komunikatem błędu wskazującym na `fetch_notes`
- Dlaczego: zmiany opisów i tabeli quick reference nie wystarczyły — LLM ma za silny prior "URL → http_call"; guardrail w kodzie daje LLM jednoznaczny sygnał w tool result

### 2026-05-17 — fetch_notes dodany do tabeli quick reference w system prompcie
- Plik(i): `prompts/systemPrompt.md`
- Co zmieniono: dodano wiersz `fetch_notes` do tabeli "Tool quick reference"; wpis `http_call` uzupełniony o "text/JSON only" — LLM dostaje sygnał wyboru narzędzia z tabeli, a nie tylko z opisów tool definitions
- Dlaczego: agent ignorował `fetch_notes` bo narzędzie nie figurowało w tabeli; dopasowywał "download URL" → `http_call`

### 2026-05-17 — ostrzeżenie przed binary w http_call + uogólnienie opisu fetch_notes
- Plik(i): `src/tools/tools.js`, `src/tools/toolsMisja.js`
- Co zmieniono: do opisu `http_call` dodano zakaz używania go dla plików binarnych (ZIP/PDF/obrazy); opis `fetch_notes` uogólniony z "Natan's notes" na neutralny — LLM ma jednoznaczny sygnał żeby wybrać dedykowane narzędzie zamiast `http_call`
- Dlaczego: w zadaniu 19 agent użył `http_call` do pobrania ZIP — handler czyta binaria przez `res.text()` i zapisuje je jako `body.raw` w artefakcie; pliki nie zostały wypakowane, notatki niedostępne

### 2026-05-17 — abort polling przy błędzie sesji + instrukcja FIFO queue
- Plik(i): `src/tools/handlers.js`, `prompts/systemPrompt.md`
- Co zmieniono: `pollHubResultsHandler` wykrywa nieprzelotny 4xx w rundzie pollingu i natychmiast propaguje ten błąd do wszystkich pozostałych pending jobIds (zamiast czekać do timeout); dodano instrukcję w system prompt o użyciu `poll_hub_results` z dummy jobIds dla FIFO queue APIs zamiast sekwencyjnych `hub_call({action:"getResult"})`
- Dlaczego: w zadaniu 17 sesja wygasła zanim agent zebrał unlock kody — poller nie przerywał przy -805 session timeout, a agent przepalał tool budget na kolejne getResult wywołania dające ten sam błąd
