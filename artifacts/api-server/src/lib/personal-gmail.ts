import { OAuth2Client } from "google-auth-library";
import { readService, saveService } from "./service-vault";
import { draftMessage, postGmailDraft } from "./gmail";
import { PipelineError } from "./pipeline-error";

export function googleOAuthReady(): boolean {
  const redirect = process.env.GOOGLE_OAUTH_REDIRECT_URI ?? "";
  const validRedirect = /^https:\/\/[^?#]+\/api\/connections\/gmail\/callback$/.test(redirect) ||
    (process.env.NODE_ENV !== "production" && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/api\/connections\/gmail\/callback$/.test(redirect));
  return Boolean(
    process.env.PERSONAL_GMAIL_ENABLED === "true" &&
    process.env.GOOGLE_OAUTH_CLIENT_ID &&
    process.env.GOOGLE_OAUTH_CLIENT_SECRET &&
    validRedirect,
  );
}

export function googleClient() {
  if (!googleOAuthReady()) throw new PipelineError("GOOGLE_APP_SETUP_REQUIRED", "Configure Google OAuth credentials and callback URL (and set PERSONAL_GMAIL_ENABLED=true) before connecting Gmail.");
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
  return postGmailDraft(accessToken, raw, "Personal Gmail", "Saved to your personally connected Gmail account. No email was sent.", email);
}
