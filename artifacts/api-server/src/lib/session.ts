import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import cookieParser from "cookie-parser";
import type { Express, Request, Response, NextFunction } from "express";

const cookieName = "outreach_session";
const lifetimeMs = 30 * 24 * 60 * 60 * 1000;
const secret = process.env.SESSION_SECRET;
if (!secret) throw new Error("SESSION_SECRET is required for private browser sessions.");

function csrfFor(session: string): string {
  return createHmac("sha256", secret!).update(`csrf:${session}`).digest("hex");
}
function readSession(req: Request): string | null {
  const value = req.signedCookies?.[cookieName];
  if (typeof value !== "string" || !/^\d{13}:[a-f0-9]{64}$/.test(value)) return null;
  return Number(value.split(":")[0]) > Date.now() ? value : null;
}
function sameOrigin(req: Request): boolean {
  if (req.get("sec-fetch-site") === "cross-site") return false;
  const origin = req.get("origin");
  if (!origin) return true; // Non-browser clients still need a signed session and CSRF token.
  try {
    const url = new URL(origin);
    const forwardedHost = req.get("x-forwarded-host")?.split(",")[0]?.trim();
    return ["https:", "http:"].includes(url.protocol) && [req.get("host"), forwardedHost].filter(Boolean).includes(url.host);
  } catch { return false; }
}
export function installSessions(app: Express): void {
  app.use(cookieParser(secret));
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!sameOrigin(req)) { res.status(403).json({ error: "Cross-origin API requests are not allowed." }); return; }
    next();
  });
  app.get("/api/session", (req, res) => {
    let session = readSession(req);
    if (!session) {
      session = `${Date.now() + lifetimeMs}:${randomBytes(32).toString("hex")}`;
      const secure = req.secure || req.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https" || process.env.NODE_ENV === "production";
      res.cookie(cookieName, session, { signed: true, httpOnly: true, secure, sameSite: secure ? "none" : "lax", partitioned: secure, maxAge: lifetimeMs, path: "/api" });
    }
    res.json({ csrfToken: csrfFor(session) });
  });
}
export function requireSession(req: Request, res: Response, next: NextFunction): void {
  const session = readSession(req);
  if (!session) { res.status(401).json({ error: "A private browser session is required. Refresh the page to reconnect." }); return; }
  if (!["GET", "HEAD"].includes(req.method)) {
    const supplied = req.get("x-csrf-token") ?? "";
    const expected = csrfFor(session);
    if (!/^[a-f0-9]{64}$/.test(supplied) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      res.status(403).json({ error: "Invalid session request token. Refresh the page and try again." }); return;
    }
  }
  res.locals.ownerId = createHash("sha256").update(session).digest("hex");
  next();
}
