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

// Narzędzia misji filesystem (zadanie 19)
import { downloadBinaryDefinition, extractZipDefinition } from "./toolsMisja.js";
import { downloadBinaryHandler, extractZipHandler } from "./handlersMisja.js";

export const toolDefinitions = [
  hubToolDefinition,
  httpCallDefinition,
  computeHashDefinition,
  planMissionDefinition,
  parallelHubCallsDefinition,
  pollHubResultsDefinition,
  downloadBinaryDefinition,
  extractZipDefinition,
];

export const toolHandlers = {
  hub_call: hubCallHandler,
  http_call: httpCallHandler,
  compute_hash: computeHashHandler,
  plan_mission: planMissionHandler,
  parallel_hub_calls: parallelHubCallsHandler,
  poll_hub_results: pollHubResultsHandler,
  download_binary: downloadBinaryHandler,
  extract_zip: extractZipHandler,
};
