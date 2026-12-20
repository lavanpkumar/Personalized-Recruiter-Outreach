import { createHash, randomBytes } from "node:crypto";
import { Router, type Request, type IRouter } from "express";
import { db, oauthAttempts, serviceConnections } from "@workspace/db";
import { and, eq, gt, lt } from "drizzle-orm";
import { SaveConnectionBody, GetProvidersResponse } from "@workspace/api-zod";
import { clerkConfigured, resolveAccess, type ServiceAccess } from "../lib/access";
import { requireSession } from "../lib/session";
import { readService, saveService, seal, unseal } from "../lib/service-vault";
import { googleClient, googleOAuthReady } from "../lib/personal-gmail";
import { geminiConfigured } from "../lib/gemini";
import { gmailConnected } from "../lib/gmail";
import { PipelineError } from "../lib/pipeline-error";
import { CodeChallengeMethod } from "google-auth-library";

export async function providerStatus(access?: ServiceAccess) {
  const authEnabled = clerkConfigured();
  if (!access) {
    return GetProvidersResponse.parse({
      recruiterSearch: true,
      llm: false,
      gmail: false,
      signedIn: false,
      isOwner: false,
      canLive: false,
      authEnabled,
      gmailOAuthReady: googleOAuthReady(),
      gmailEmail: null,
    });
  }

  const [storedGemini, storedGmail] = await Promise.all([
    readService(access.userId, "gemini"),
    readService(access.userId, "gmail"),
  ]);

  const llm = access.isOwner
    ? geminiConfigured() || Boolean(storedGemini?.apiKey)
    : Boolean(storedGemini?.apiKey);
  const gmail = access.isOwner
    ? (await gmailConnected()) || Boolean(storedGmail?.refreshToken)
    : Boolean(storedGmail?.refreshToken);

  return GetProvidersResponse.parse({
    recruiterSearch: true,
    llm,
    gmail,
    signedIn: true,
    isOwner: access.isOwner,
    // Recruiter discovery is built-in & free; Gmail OAuth is optional (compose fallback works without it).
    canLive: llm,
    authEnabled,
    gmailOAuthReady: googleOAuthReady(),
    gmailEmail: typeof storedGmail?.email === "string" ? storedGmail.email : null,
  });
}

const router: IRouter = Router();
router.use(requireSession);
router.use(async (req, res, next) => {
  const access = await resolveAccess(req);
  if (!access) { res.status(401).json({ error: "Sign in to manage your personal connections." }); return; }
  res.locals.access = access;
  next();
});

router.get("/", async (_req, res) => { res.json(await providerStatus(res.locals.access)); });

router.post("/gmail/start", async (_req, res) => {
  try {
    const client = googleClient();
    const access: ServiceAccess = res.locals.access;
    if (access.isOwner && clerkConfigured() && (await gmailConnected())) {
      res.status(400).json({ error: "Your owner account already uses its workspace Gmail connection." });
      return;
    }
    const state = randomBytes(32).toString("base64url");
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
    await db.delete(oauthAttempts).where(lt(oauthAttempts.expiresAt, new Date()));
    await db.insert(oauthAttempts).values({
      stateHash: createHash("sha256").update(state).digest("hex"),
      userId: access.userId,
      browserOwnerId: res.locals.ownerId,
      verifier: seal(access.userId, "oauth", { codeVerifier }),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });
    res.json({
      url: client.generateAuthUrl({
        access_type: "offline",
        prompt: "consent select_account",
        scope: ["openid", "email", "https://www.googleapis.com/auth/gmail.compose"],
        state,
        code_challenge: codeChallenge,
        code_challenge_method: CodeChallengeMethod.S256,
      }),
    });
  } catch (error) {
    if (!(error instanceof PipelineError)) throw error;
    res.status(503).json({ error: error.message, code: error.code });
  }
});

router.get("/gmail/callback", async (req, res) => {
  res.set("Referrer-Policy", "no-referrer");
  try {
    const access: ServiceAccess = res.locals.access;
    if (typeof req.query.state !== "string" || req.query.state.length > 200) throw new Error("Invalid state");
    const [attempt] = await db.delete(oauthAttempts).where(and(
      eq(oauthAttempts.stateHash, createHash("sha256").update(req.query.state).digest("hex")),
      eq(oauthAttempts.userId, access.userId),
      eq(oauthAttempts.browserOwnerId, res.locals.ownerId),
      gt(oauthAttempts.expiresAt, new Date()),
    )).returning();
    if (!attempt || typeof req.query.code !== "string" || req.query.code.length > 4096) throw new Error("Invalid authorization");
    const client = googleClient();
    const verifier = unseal(access.userId, "oauth", attempt.verifier);
    const { tokens } = await client.getToken({ code: req.query.code, codeVerifier: String(verifier.codeVerifier) });
    if (!tokens.id_token || !tokens.refresh_token || !tokens.scope?.split(" ").includes("https://www.googleapis.com/auth/gmail.compose")) throw new Error("Incomplete authorization");
    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: process.env.GOOGLE_OAUTH_CLIENT_ID });
    const claims = ticket.getPayload();
    if (!claims?.email || !claims.email_verified) throw new Error("Unverified Google account");
    await saveService(access.userId, "gmail", { refreshToken: tokens.refresh_token, email: claims.email, googleSubject: claims.sub });
    res.redirect(303, "/connections?gmail=connected");
  } catch {
    res.redirect(303, "/connections?gmail=error");
  }
});

router.put("/:provider", async (req, res) => {
  const access: ServiceAccess = res.locals.access;
  if (access.isOwner && clerkConfigured()) {
    res.status(403).json({ error: "Owner services are managed via server environment variables when Clerk multi-user mode is enabled." });
    return;
  }
  const body = SaveConnectionBody.safeParse(req.body);
  const provider = req.params.provider;
  if (provider !== "gemini" || !body.success || /[\s\u0000-\u001f]/.test(body.data.apiKey)) {
    res.status(400).json({ error: "Provide a valid Google Gemini API key." });
    return;
  }
  await saveService(access.userId, "gemini", { apiKey: body.data.apiKey });
  res.status(204).end();
});

router.delete("/:provider", async (req: Request, res) => {
  const access: ServiceAccess = res.locals.access;
  if ((access.isOwner && clerkConfigured()) || !["gemini", "gmail"].includes(String(req.params.provider))) {
    res.status(403).json({ error: "Only your own personal connections can be removed here." });
    return;
  }
  // Remove locally even if Google is unavailable; future runs cannot load this token.
  if (req.params.provider === "gmail") {
    const gmail = await readService(access.userId, "gmail");
    if (typeof gmail?.refreshToken === "string" && googleOAuthReady()) {
      try { await googleClient().revokeToken(gmail.refreshToken); } catch { /* Local disconnect still takes effect. */ }
    }
  }
  await db.delete(serviceConnections).where(and(eq(serviceConnections.userId, access.userId), eq(serviceConnections.provider, String(req.params.provider))));
  res.status(204).end();
});

export default router;
