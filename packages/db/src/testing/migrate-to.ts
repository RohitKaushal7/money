/** Test-only: apply a folder's migrations up to, but not including, `before`. */
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

export async function migrateUpTo(
	store: "app" | "control",
	url: string,
	before: string,
	scratch: string,
): Promise<void> {
	const folder = join(scratch, `${store}-before-${before}`);
	cpSync(
		fileURLToPath(new URL(`../migrations/${store}`, import.meta.url)),
		folder,
		{ recursive: true },
	);
	const path = join(folder, "meta", "_journal.json");
	const journal = JSON.parse(readFileSync(path, "utf8"));
	const at = journal.entries.findIndex(
		(e: { tag: string }) => e.tag === before,
	);
	if (at < 0) throw new Error(`no migration called ${before}`);
	journal.entries = journal.entries.slice(0, at);
	writeFileSync(path, JSON.stringify(journal));
	const client = createClient({ url });
	await migrate(drizzle({ client }), { migrationsFolder: folder });
	client.close();
}
