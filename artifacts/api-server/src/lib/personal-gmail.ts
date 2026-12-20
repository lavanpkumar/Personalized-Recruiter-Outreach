import { OAuth2Client } from "google-auth-library";
import { readService, saveService } from "./service-vault";
import { draftMessage } from "./gmail";
import { PipelineError } from "./pipeline-error";

export function googleOAuthReady(): boolean {
  return Boolean(process.env.PERSONAL_GMAIL_ENABLED === "true" && process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET &&
    /^https:\/\/[^?#]+\/api\/connections\/gmail\/callback$/.test(process.env.GOOGLE_OAUTH_REDIRECT_URI ?? ""));
}
export function googleClient() {
  if (!googleOAuthReady()) throw new PipelineError("GOOGLE_APP_SETUP_REQUIRED", "The app owner must configure a Google OAuth client and callback URL before personal Gmail accounts can connect. Your owner's Gmail will never be substituted.");
  return new OAuth2Client(process.env.GOOGLE_OAUTH_CLIENT_ID, process.env.GOOGLE_OAUTH_CLIENT_SECRET, process.env.GOOGLE_OAUTH_REDIRECT_URI);
}
export async function createPersonalDraft(userId: string, runId: string, email: Record<string, unknown>): Promise<Record<string, unknown>> {
  const connection = await readService(userId, "gmail");
  if (!connection || typeof connection.refreshToken !== "string") throw new PipelineError("PERSONAL_GMAIL_REQUIRED", "Connect your own Gmail in Connections. The owner's Gmail will not be used.");
  const client = googleClient();
  client.setCredentials({ refresh_token: connection.refreshToken });
  let accessToken: string;
  try {
    const result = await client.getAccessToken();
    if (!result.token) throw new Error("Missing access token");
    accessToken = result.token;
    if (client.credentials.refresh_token && client.credentials.refresh_token !== connection.refreshToken) {
      await saveService(userId, "gmail", { ...connection, refreshToken: client.credentials.refresh_token });
    }
  } catch { throw new PipelineError("PERSONAL_GMAIL_RECONNECT", "Your Gmail authorization expired or was revoked. Reconnect your own Gmail; no owner connection was used."); }
  const raw = draftMessage(runId, email);
  try {
    // Only this user's access token, fixed draft endpoint, and no write retries.
    const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
      method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { raw } }), signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new PipelineError("PERSONAL_GMAIL_DRAFT_FAILED", "Your Gmail account did not confirm draft creation. Check your Drafts before trying again; reconnect if access was revoked. No email was sent.");
    const result = await response.json() as { id?: string };
    if (!result.id) throw new Error("Missing draft id");
    return { ...email, provider: "Personal Gmail", simulated: false, draftCreated: true, draftId: result.id, gmailUrl: "https://mail.google.com/mail/u/0/#drafts", note: "Saved to your personally connected Gmail account. No email was sent." };
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    throw new PipelineError("GMAIL_DRAFT_UNCERTAIN", "Your Gmail response was interrupted. A draft may exist in your account; check Drafts before trying again. No email was sent.");
  }
}
