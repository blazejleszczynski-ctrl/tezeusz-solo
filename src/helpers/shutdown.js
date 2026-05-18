import { getTokenSummary } from "./tokenCount.js";
import { logSuccess, logError } from "./logger.js";

const WORKSPACE_PATH = "./workspace";
const LOGS_PATH = "./workspace/logs";

export async function shutdown(status) {
  const { total, input, output, cached, cachedPercent } = getTokenSummary();

  console.log(`
===========================================================================
Total tokens used:              ${total}
Input tokens used:              ${input}
Output tokens used:             ${output}
Cached tokens:                  ${cached}
Percentage of cached tokens:    ${cachedPercent}%

Twoje artefakty zostały zapisane w: ${WORKSPACE_PATH}
Twoje logi zostały zapisane w:      ${LOGS_PATH}
===========================================================================`);

  if (status === "completed" || status === "canceled") {
    logSuccess(`Misja zakończona: ${status}`);
  } else {
    logError(`Misja zakończona: ${status}`);
  }
}
