import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { timestamps } from "./_helpers";

/**
 * People other than the owner whose name a holding can be in, for tax planning (ADR-0019). Not users: they have
 * no login and no data of their own beyond the holdings that point here (`investments.owner_id`). The owner is
 * never a row.
 */
export const people = sqliteTable("people", {
	id: integer("id").primaryKey({ autoIncrement: true }),
	name: text("name").notNull().unique(),
	/** upper case; stored in full, only ever returned masked */
	pan: text("pan").unique(),
	/** PersonRelation in @money/shared: decides whose tax a gift's income falls under */
	relation: text("relation").notNull(),
	birthYear: integer("birth_year"),
	...timestamps,
});
