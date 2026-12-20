import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Express } from "express";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { installSessions } from "./lib/session";
import { clerkConfigured } from "./lib/access";
import { clerkMiddleware } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import { CLERK_PROXY_PATH, clerkProxyMiddleware, getClerkProxyHost } from "./middlewares/clerkProxyMiddleware";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

if (clerkConfigured()) {
  app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
  app.use(clerkMiddleware((req) => ({
    publishableKey: publishableKeyFromHost(getClerkProxyHost(req) ?? "", process.env.CLERK_PUBLISHABLE_KEY),
  })));
}

installSessions(app);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

// In standalone / production mode, serve the built React frontend from the same Express server.
if (process.env.SERVE_STATIC !== "false") {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const staticCandidates = [
    path.resolve(here, "../../outreach-web/dist/public"),
    path.resolve(here, "../../../outreach-web/dist/public"),
    path.resolve(process.cwd(), "artifacts/outreach-web/dist/public"),
  ];
  const staticDir = staticCandidates.find((dir) => existsSync(path.join(dir, "index.html")));
  if (staticDir) {
    app.use(express.static(staticDir));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(staticDir, "index.html"));
    });
  }
}

app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  req.log.error({ errorType: err instanceof Error ? err.name : "unknown" }, "Request failed");
  const status = typeof err === "object" && err !== null && "status" in err ? Number(err.status) : 500;
  if (!res.headersSent) res.status(status === 400 || status === 413 ? status : 500).json({ error: status === 400 ? "Invalid JSON request." : status === 413 ? "Request is too large. Resume text is limited to 50,000 characters." : "The server could not complete this request. Please try again." });
});

export default app;
