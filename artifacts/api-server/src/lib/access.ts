import type { Request } from "express";
import { clerkClient, getAuth } from "@clerk/express";
import { PipelineError } from "./pipeline-error";

export type ServiceAccess = { userId: string; isOwner: boolean };

export function ownerEmailMatches(emails: { emailAddress: string; verification: { status: string } | null }[], configured = process.env.APP_OWNER_EMAIL): boolean {
  return Boolean(configured?.trim()) && emails.some(e => e.verification?.status === "verified" && e.emailAddress.toLowerCase() === configured!.trim().toLowerCase());
}

export async function resolveAccess(req: Request): Promise<ServiceAccess | undefined> {
  const { userId } = getAuth(req);
  if (!userId) return undefined;
  // Resolve verified identity server-side; never trust a browser-supplied role or email.
  const user = await clerkClient.users.getUser(userId);
  return { userId, isOwner: ownerEmailMatches(user.emailAddresses) };
}

export function requireLiveIdentity(access?: ServiceAccess): asserts access is ServiceAccess {
  if (!access?.userId) throw new PipelineError("LIVE_AUTH_REQUIRED", "Sign in to use Live mode. Public visitors cannot use the owner's services.");
}
