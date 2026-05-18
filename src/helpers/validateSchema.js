export const RESPONSE_SCHEMA = {
  is_progress:             { type: "boolean",  required: true },
  mission_completed:       { type: "boolean",  required: true },
  artifact_summary:        { type: "string",   required: true, minLength: 1, maxLength: 400 },
  llm_note:                { type: "string",   required: false, nullable: true },
  new_artifacts_relevance: {
    type: "array", required: false, default: [],
    items: {
      artifactId: { type: "string",  required: true },
      relevance:  { type: "enum",    values: ["HIGH", "MID", "LOW"], required: true },
    },
  },
  update_relevance: {
    type: "array", required: false, default: [],
    items: {
      artifactId: { type: "string",  required: true },
      relevance:  { type: "enum",    values: ["HIGH", "MID", "LOW"], required: true },
    },
  },
  plan_status_updates: {
    type: "array", required: false, default: [],
    items: {
      stepId: { type: "string", required: true },
      status: { type: "enum",   values: ["pending", "in_progress", "completed", "canceled"], required: true },
    },
  },
  new_plan_steps: {
    type: "array", required: false, default: [],
    items: {
      id:        { type: "string", required: true },
      desc:      { type: "string", required: true },
      status:    { type: "enum",   values: ["pending", "in_progress", "completed", "canceled"], required: true },
      dependsOn: { type: "array",  required: false, default: [] },
    },
  },
};

function validateItem(item, itemSchema, path) {
  for (const [field, rule] of Object.entries(itemSchema)) {
    if (rule.required && !(field in item)) {
      return `Missing required item field "${path}.${field}"`;
    }
    if (!(field in item)) continue;
    const val = item[field];
    if (rule.type === "enum") {
      if (!rule.values.includes(val)) {
        return `Field "${path}.${field}" must be one of [${rule.values.join(", ")}], got "${val}"`;
      }
    } else if (rule.type === "string" && typeof val !== "string") {
      return `Field "${path}.${field}" must be a string`;
    } else if (rule.type === "boolean" && typeof val !== "boolean") {
      return `Field "${path}.${field}" must be a boolean`;
    } else if (rule.type === "array" && !Array.isArray(val)) {
      return `Field "${path}.${field}" must be an array`;
    }
  }
  return null;
}

export function validateSchema(raw) {
  let parsed;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return { valid: false, message: `Response is not valid JSON: ${String(raw).slice(0, 200)}` };
  }

  for (const [field, rule] of Object.entries(RESPONSE_SCHEMA)) {
    if (rule.required && !(field in parsed)) {
      return { valid: false, message: `Missing required field "${field}" (expected ${rule.type})` };
    }
    if (!(field in parsed)) continue;

    const val = parsed[field];

    if (rule.nullable && (val === null || val === undefined)) continue;

    if (rule.type === "boolean" && typeof val !== "boolean") {
      return { valid: false, message: `Field "${field}" must be boolean, got ${typeof val}` };
    }
    if (rule.type === "string") {
      if (typeof val !== "string") {
        return { valid: false, message: `Field "${field}" must be string, got ${typeof val}` };
      }
      if (rule.minLength && val.length < rule.minLength) {
        return { valid: false, message: `Field "${field}" must not be empty` };
      }
      if (rule.maxLength && val.length > rule.maxLength) {
        return { valid: false, message: `Field "${field}" exceeds maxLength ${rule.maxLength} (got ${val.length})` };
      }
    }
    if (rule.type === "array") {
      if (!Array.isArray(val)) {
        return { valid: false, message: `Field "${field}" must be array, got ${typeof val}` };
      }
      if (rule.items) {
        for (let i = 0; i < val.length; i++) {
          const err = validateItem(val[i], rule.items, `${field}[${i}]`);
          if (err) return { valid: false, message: err };
        }
      }
    }
  }

  for (const [field, rule] of Object.entries(RESPONSE_SCHEMA)) {
    if (rule.type === "array" && !(field in parsed)) {
      parsed[field] = rule.default ?? [];
    }
  }

  return { valid: true, parsed };
}
