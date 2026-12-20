import { pgTable, uuid, text, timestamp, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

// Content-free quota receipts: deletion must not reset shared provider safety limits.
export const deletedRunUsage = pgTable("deleted_run_usage", {
  id: uuid("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  mode: text("mode").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
}, table => [index("deleted_run_usage_created_idx").on(table.createdAt)]);
export const insertDeletedRunUsageSchema = createInsertSchema(deletedRunUsage);
export type DeletedRunUsageRow = typeof deletedRunUsage.$inferSelect;
