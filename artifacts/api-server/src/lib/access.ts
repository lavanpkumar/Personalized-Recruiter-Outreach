import type { Request } from "express";
import { clerkClient, getAuth } from "@clerk/express";
import { PipelineError } from "./pipeline-error";

export type ServiceAccess = { userId: string; isOwner: boolean };

export function clerkConfigured(): boolean {
  return Boolean(process.env.CLERK_PUBLISHABLE_KEY?.trim() && process.env.CLERK_SECRET_KEY?.trim());
}

export function ownerEmailMatches(emails: { emailAddress: string; verification: { status: string } | null }[], configured = process.env.APP_OWNER_EMAIL): boolean {
  return Boolean(configured?.trim()) && emails.some(e => e.verification?.status === "verified" && e.emailAddress.toLowerCase() === configured!.trim().toLowerCase());
}

export async function resolveAccess(req: Request): Promise<ServiceAccess | undefined> {
  if (!clerkConfigured()) {
    // Standalone single-user mode: no Clerk account required; session cookies + CSRF still protect runs.
    return { userId: "local-owner", isOwner: true };
  }
  const { userId } = getAuth(req);
  if (!userId) return undefined;
  // Resolve verified identity server-side; never trust a browser-supplied role or email.
  const user = await clerkClient.users.getUser(userId);
  return { userId, isOwner: ownerEmailMatches(user.emailAddresses) };
}

export function requireLiveIdentity(access?: ServiceAccess): asserts access is ServiceAccess {
  if (!access?.userId) throw new PipelineError("LIVE_AUTH_REQUIRED", "Sign in to use Live mode. Public visitors cannot use the owner's services.");
}
