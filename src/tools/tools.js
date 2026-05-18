// ── hub_call ──────────────────────────────────────────────────────────────────

export const hubToolDefinition = {
  type: "function",
  function: {
    name: "hub_call",
    description:
      "Send a single synchronous request to the mission hub. " +
      "Authentication (apikey) is handled automatically. " +
      "Use for all hub interactions: help queries, submitting answers, task-specific actions. " +
      "For 2+ independent hub calls at once, use parallel_hub_calls instead. " +
      "DOMAIN errors (4xx) are returned as results with full body — read them, they often contain hints. " +
      "FATAL errors (401) stop the agent immediately. " +
      "TRANSIENT errors (429, 5xx) are retried automatically.",
    parameters: {
      type: "object",
      properties: {
        answer: {
          description:
            "The answer/payload to send to the hub. " +
            "For single actions: pass an object, e.g. {\"action\": \"help\"}. " +
            "For batch mode: pass an ARRAY of action objects, e.g. [{\"action\": \"createDirectory\", \"path\": \"/docs\"}, {\"action\": \"createFile\", \"path\": \"/docs/readme\", \"content\": \"hello\"}].",
          oneOf: [
            { type: "object", additionalProperties: true },
            { type: "array", items: { type: "object", additionalProperties: true } },
          ],
        },
        task: {
          type: "string",
          description: "Optional task name override. Defaults to MISSION_NAME from config.",
        },
      },
      required: ["answer"],
    },
  },
};

// ── http_call ─────────────────────────────────────────────────────────────────

export const httpCallDefinition = {
  type: "function",
  function: {
    name: "http_call",
    description:
      "Make an HTTP request to an external service outside the mission hub. " +
      "Supports JSON and form-urlencoded bodies. " +
      "HTML responses are automatically parsed to plain text with form fields and links extracted. " +
      "Session cookies are stored and reused automatically within a session. " +
      "Follows HTTP redirects manually to preserve Set-Cookie headers across hops. " +
      "Do NOT use for hub interactions — use hub_call or parallel_hub_calls instead. " +
      "Do NOT use for binary files (ZIP, images, PDFs) — use fetch_notes or a dedicated binary tool instead.",
    parameters: {
      type: "object",
      properties: {
        method: {
          type: "string",
          enum: ["GET", "POST", "PUT", "PATCH", "DELETE"],
          description: "HTTP method.",
        },
        url: {
          type: "string",
          description: "Full URL including protocol.",
        },
        headers: {
          type: "object",
          description: "Optional HTTP headers. Content-Type defaults to application/json.",
          additionalProperties: { type: "string" },
        },
        body: {
          type: "object",
          description: "Optional request body. Serialized as JSON or form-urlencoded based on Content-Type.",
          additionalProperties: true,
        },
      },
      required: ["method", "url"],
    },
  },
};

// ── compute_hash ──────────────────────────────────────────────────────────────

export const computeHashDefinition = {
  type: "function",
  function: {
    name: "compute_hash",
    description:
      "Compute a cryptographic hash of a string. " +
      "Supports SHA1, SHA256, MD5. Returns the hash as a lowercase hex string. " +
      "Use to generate disarm codes or verify data integrity.",
    parameters: {
      type: "object",
      properties: {
        input: {
          type: "string",
          description: "The string to hash",
        },
        algorithm: {
          type: "string",
          enum: ["sha1", "sha256", "md5"],
          description: "Hash algorithm to use (default: sha1)",
        },
      },
      required: ["input"],
    },
  },
};

// ── plan_mission ──────────────────────────────────────────────────────────────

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
              status: {
                type: "string",
                enum: ["pending", "in_progress", "completed", "failed"],
                description: "Initial status.",
              },
              dependsOn: {
                type: "array",
                items: { type: "string" },
                description: "IDs of steps this step depends on.",
              },
              parallel: {
                type: "boolean",
                description: "True if this step can run in parallel with others.",
              },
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

// ── parallel_hub_calls ────────────────────────────────────────────────────────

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

// ── poll_hub_results ──────────────────────────────────────────────────────────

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
