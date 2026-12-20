import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Load root .env automatically when running locally without an external env injector.
const here = path.dirname(fileURLToPath(import.meta.url));
for (const candidate of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(here, "../../.env"),
  path.resolve(here, "../../../.env"),
]) {
  if (existsSync(candidate)) {
    try {
      process.loadEnvFile?.(candidate);
    } catch {
      /* Ignore unreadable .env; explicit environment variables still apply. */
    }
    break;
  }
}

const [{ default: app }, { logger }, { recoverInterruptedRuns }] = await Promise.all([
  import("./app"),
  import("./lib/logger"),
  import("./lib/pipeline"),
]);

const defaultPort = process.env.NODE_ENV === "production" ? "3000" : "3001";
const rawPort = process.env["PORT"] || defaultPort;
const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

await recoverInterruptedRuns();
app.listen(port, "0.0.0.0", (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});
