import { pgTable, text, timestamp, primaryKey } from "drizzle-orm/pg-core";

export const serviceConnections = pgTable("service_connections", {
  userId: text("user_id").notNull(),
  provider: text("provider").notNull(),
  ciphertext: text("ciphertext").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.userId, table.provider] })]);

export const oauthAttempts = pgTable("oauth_attempts", {
  stateHash: text("state_hash").primaryKey(),
  userId: text("user_id").notNull(),
  browserOwnerId: text("browser_owner_id").notNull(),
  verifier: text("verifier").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
