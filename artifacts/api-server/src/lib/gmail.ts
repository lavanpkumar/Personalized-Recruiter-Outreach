import { OAuth2Client } from "google-auth-library";
import { PipelineError } from "./pipeline-error";

export function gmailEnvConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() &&
    process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() &&
    process.env.GMAIL_REFRESH_TOKEN?.trim(),
  );
}

export async function gmailConnected(): Promise<boolean> {
  return gmailEnvConfigured();
}

export function draftMessage(runId: string, email: Record<string, unknown>): string {
  const to = email.to;
  const subject = email.subject;
  const body = email.body;
  if (typeof to !== "string" || to.length > 254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(to) ||
      typeof subject !== "string" || !subject.trim() || subject.length > 200 || /[\u0000-\u001f\u007f]/.test(subject) ||
      typeof body !== "string" || !body.trim() || body.length > 12000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body) ||
      !/^[a-zA-Z0-9-]+$/.test(runId)) {
    throw new PipelineError("INVALID_EMAIL", "The reviewed recipient or email is invalid. No Gmail request was made.");
  }
  const encodedBody = Buffer.from(body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").match(/.{1,76}/g)!.join("\r\n");
  const raw = [
    `To: ${to}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`,
    `Message-ID: <outreach-${runId}@draft.local>`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "", encodedBody,
  ].join("\r\n");
  return Buffer.from(raw, "utf8").toString("base64url");
}

export function gmailComposeUrl(email: { to: string; subject: string; body: string }): string {
  const url = new URL("https://mail.google.com/mail/");
  url.searchParams.set("view", "cm");
  url.searchParams.set("fs", "1");
  url.searchParams.set("to", email.to);
  url.searchParams.set("su", email.subject);
  url.searchParams.set("body", email.body);
  return url.toString();
}

export async function postGmailDraft(accessToken: string, raw: string, providerLabel: string, note: string, email: Record<string, unknown>): Promise<Record<string, unknown>> {
  // Draft creation is non-idempotent. Never retry this POST automatically.
  try {
    const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { raw } }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      throw new PipelineError(`GMAIL_HTTP_${response.status}`, response.status === 401 || response.status === 403
        ? "Gmail access was rejected. Reconnect Gmail before starting a new run. No email was sent."
        : "Gmail did not confirm draft creation. Check the connected mailbox's Drafts before trying again. No email was sent.");
    }
    const draft = await response.json() as { id?: string; message?: { id?: string } };
    if (!draft.id) throw new Error("Missing draft id");
    return { ...email, simulated: false, provider: providerLabel, draftCreated: true, draftId: draft.id, gmailUrl: "https://mail.google.com/mail/u/0/#drafts", note };
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    throw new PipelineError("GMAIL_DRAFT_UNCERTAIN", "Gmail's response was interrupted. A draft may already exist. Check the connected mailbox's Drafts before starting another run. No email was sent.");
  }
}

export async function createGmailDraft(runId: string, email: Record<string, unknown>): Promise<Record<string, unknown>> {
  const raw = draftMessage(runId, email);
  if (!gmailEnvConfigured()) {
    const to = String(email.to);
    const subject = String(email.subject);
    const body = String(email.body);
    return {
      ...email,
      simulated: false,
      provider: "Manual Gmail Compose (no OAuth required)",
      draftCreated: false,
      readyToCopy: true,
      gmailComposeUrl: gmailComposeUrl({ to, subject, body }),
      note: "Gmail OAuth is not connected. Your reviewed email is ready to copy or open directly in Gmail Compose. Nothing was sent.",
    };
  }
  const client = new OAuth2Client(
    process.env.GOOGLE_OAUTH_CLIENT_ID,
    process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    process.env.GOOGLE_OAUTH_REDIRECT_URI || undefined,
  );
  client.setCredentials({ refresh_token: process.env.GMAIL_REFRESH_TOKEN });
  let accessToken: string;
  try {
    const tokenRes = await client.getAccessToken();
    if (!tokenRes.token) throw new Error("Missing access token");
    accessToken = tokenRes.token;
  } catch {
    throw new PipelineError("GMAIL_AUTH_FAILED", "Workspace Gmail OAuth token could not be refreshed. Check GMAIL_REFRESH_TOKEN and Google OAuth credentials. No email was sent.");
  }
  return postGmailDraft(accessToken, raw, "Gmail", "Saved to the connected Gmail account. No email was sent.", email);
}
