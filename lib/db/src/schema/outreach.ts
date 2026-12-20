import { pgTable, uuid, jsonb, timestamp, text, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

// A run snapshot (including ordered events) is committed atomically on each transition.
export const outreachRuns = pgTable("outreach_runs", {
  id: uuid("id").primaryKey(),
  ownerId: text("owner_id").notNull().default("legacy-unclaimed"),
  input: jsonb("input").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("outreach_runs_owner_created_idx").on(table.ownerId, table.createdAt)]);
export const insertOutreachRunSchema = createInsertSchema(outreachRuns);
export type OutreachRunRow = typeof outreachRuns.$inferSelect;
