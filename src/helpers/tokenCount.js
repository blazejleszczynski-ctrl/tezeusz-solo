let totalInput = 0;
let totalOutput = 0;
let totalCached = 0;

export function addTokens({ input = 0, output = 0, cached = 0 }) {
  totalInput += input;
  totalOutput += output;
  totalCached += cached;
}

export function getTokenSummary() {
  const total = totalInput + totalOutput;
  const cachedPercent = total > 0 ? ((totalCached / total) * 100).toFixed(1) : "0.0";
  return { total, input: totalInput, output: totalOutput, cached: totalCached, cachedPercent };
}
