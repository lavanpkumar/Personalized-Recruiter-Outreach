import { spawn } from "node:child_process";

const apiPort = process.env.API_PORT || "3001";
const webPort = process.env.PORT || "5173";
const useShell = process.platform === "win32";

const procs = [
  spawn("pnpm", ["--filter", "@workspace/api-server", "run", "dev"], {
    stdio: "inherit",
    shell: useShell,
    env: { ...process.env, NODE_ENV: "development", PORT: apiPort, SERVE_STATIC: "false" },
  }),
  spawn("pnpm", ["--filter", "@workspace/outreach-web", "run", "dev"], {
    stdio: "inherit",
    shell: useShell,
    env: { ...process.env, PORT: webPort, API_PORT: apiPort, BASE_PATH: process.env.BASE_PATH || "/" },
  }),
];

function shutdown(signal) {
  for (const child of procs) {
    if (!child.killed) child.kill(signal);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

for (const child of procs) {
  child.on("exit", (code) => {
    if (code && code !== 0) {
      shutdown("SIGTERM");
      process.exit(code);
    }
  });
}
