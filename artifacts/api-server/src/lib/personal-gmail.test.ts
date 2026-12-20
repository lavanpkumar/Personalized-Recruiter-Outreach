import assert from "node:assert/strict";
import test from "node:test";
import { googleClient, googleOAuthReady } from "./personal-gmail";
import { PipelineError } from "./pipeline-error";

test("public Gmail stays disabled without explicit opt-in, even with OAuth credentials", () => {
  const config = {
    GOOGLE_OAUTH_CLIENT_ID: "synthetic-client.apps.googleusercontent.com",
    GOOGLE_OAUTH_CLIENT_SECRET: "synthetic-test-secret",
    GOOGLE_OAUTH_REDIRECT_URI: "https://example.com/api/connections/gmail/callback",
    PERSONAL_GMAIL_ENABLED: "false",
  };
  const previous = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, config);
    assert.equal(googleOAuthReady(), false);
    assert.throws(() => googleClient(), (error: unknown) =>
      error instanceof PipelineError && error.code === "GOOGLE_APP_SETUP_REQUIRED");
    delete process.env.PERSONAL_GMAIL_ENABLED;
    assert.equal(googleOAuthReady(), false);
    process.env.PERSONAL_GMAIL_ENABLED = "true";
    assert.equal(googleOAuthReady(), true);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
