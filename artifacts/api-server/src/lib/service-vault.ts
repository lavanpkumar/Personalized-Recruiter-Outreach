import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { db, serviceConnections } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { PipelineError } from "./pipeline-error";
import type { ServiceAccess } from "./access";

type Provider = "hunter" | "anthropic" | "gmail";
function key() {
  if (!process.env.SESSION_SECRET) throw new Error("SESSION_SECRET required");
  return Buffer.from(hkdfSync("sha256", process.env.SESSION_SECRET, "outreach-vault-v1", "service-credentials", 32));
}
export function seal(userId: string, provider: string, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(`${userId}:${provider}`));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(v => v.toString("base64url")).join(".");
}
export function unseal(userId: string, provider: string, ciphertext: string): Record<string, unknown> {
  try {
    const [iv, tag, data] = ciphertext.split(".").map(v => Buffer.from(v, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", key(), iv!);
    decipher.setAAD(Buffer.from(`${userId}:${provider}`));
    decipher.setAuthTag(tag!);
    return JSON.parse(Buffer.concat([decipher.update(data!), decipher.final()]).toString("utf8"));
  } catch { throw new PipelineError("CONNECTION_UNREADABLE", "This personal connection can no longer be read. Disconnect and reconnect it."); }
}
export async function saveService(userId: string, provider: Provider, value: unknown) {
  const ciphertext = seal(userId, provider, value);
  await db.insert(serviceConnections).values({ userId, provider, ciphertext }).onConflictDoUpdate({ target: [serviceConnections.userId, serviceConnections.provider], set: { ciphertext, updatedAt: new Date() } });
}
export async function readService(userId: string, provider: Provider) {
  const [row] = await db.select().from(serviceConnections).where(and(eq(serviceConnections.userId, userId), eq(serviceConnections.provider, provider)));
  return row ? unseal(userId, provider, row.ciphertext) : null;
}
export async function personalKey(access: ServiceAccess, provider: "hunter" | "anthropic"): Promise<string> {
  const value = await readService(access.userId, provider);
  if (typeof value?.apiKey !== "string") throw new PipelineError("PERSONAL_CONNECTION_REQUIRED", `Connect your own ${provider === "anthropic" ? "Claude" : "Hunter"} API key in Connections. The owner's key will not be used.`);
  return value.apiKey;
}
