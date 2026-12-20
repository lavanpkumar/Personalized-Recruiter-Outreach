import { ReplitConnectors } from "@replit/connectors-sdk";
import { PipelineError } from "./pipeline-error";

const connectors = new ReplitConnectors();
let status: { ready: boolean; expires: number } | undefined;

export async function gmailConnected(): Promise<boolean> {
  if (status && status.expires > Date.now()) return status.ready;
  let ready = false;
  try {
    const response = await connectors.proxy("google-mail", "/gmail/v1/users/me/profile", { method: "GET", signal: AbortSignal.timeout(10000) });
    ready = response.ok;
  } catch { /* Report disconnected rather than exposing connector details. */ }
  status = { ready, expires: Date.now() + 60000 };
  return ready;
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

export async function createGmailDraft(runId: string, email: Record<string, unknown>): Promise<Record<string, unknown>> {
  const raw = draftMessage(runId, email);
  // Draft creation is non-idempotent. Never retry this POST automatically.
  try {
    const response = await connectors.proxy("google-mail", "/gmail/v1/users/me/drafts", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: { raw } }), signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      throw new PipelineError(`GMAIL_HTTP_${response.status}`, response.status === 401 || response.status === 403
        ? "Gmail access was rejected. Reconnect Gmail before starting a new run. No email was sent."
        : "Gmail did not confirm draft creation. Check the connected mailbox's Drafts before trying again. No email was sent.");
    }
    const draft = await response.json() as { id?: string; message?: { id?: string } };
    if (!draft.id) throw new Error("Missing draft id");
    return { ...email, simulated: false, provider: "Gmail", draftCreated: true, draftId: draft.id, gmailUrl: "https://mail.google.com/mail/u/0/#drafts", note: "Saved to the workspace-connected Gmail account. No email was sent." };
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    throw new PipelineError("GMAIL_DRAFT_UNCERTAIN", "Gmail's response was interrupted. A draft may already exist. Check the connected mailbox's Drafts before starting another run. No email was sent.");
  }
}
