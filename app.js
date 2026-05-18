import { readFileSync } from "fs";
import { startupProcedure, getPlanMandate } from "./src/helpers/startup.js";
import { hello } from "./src/helpers/hello.js";
import { shutdown } from "./src/helpers/shutdown.js";
import { run } from "./src/orch.js";
import { logError } from "./src/helpers/logger.js";
import { HUB_API_KEY } from "./src/config.js";

process.on("uncaughtException", async (err) => {
  logError("uncaughtException", err.message);
  await shutdown("error");
  process.exit(1);
});

process.on("unhandledRejection", async (reason) => {
  logError("unhandledRejection", String(reason));
  await shutdown("error");
  process.exit(1);
});

process.on("SIGINT", async () => {
  await shutdown("canceled");
  process.exit(0);
});

const task = readFileSync("./zadania/zadanie.md", "utf-8")
  .replace(/HUB_API_KEY/g, HUB_API_KEY);

await startupProcedure();
const planMandate = await getPlanMandate();
hello(task);
const status = await run(planMandate + task);
await shutdown(status);
