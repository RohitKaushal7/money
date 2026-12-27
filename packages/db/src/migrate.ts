import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

import { anchoredDataDir } from "./index";
import { seedAppDefaults } from "./seed";

const CONTROL_MIGRATIONS = fileURLToPath(
	new URL("./migrations/control", import.meta.url),
);
const APP_MIGRATIONS = fileURLToPath(
	new URL("./migrations/app", import.meta.url),
);

export async function runControlMigrations(url: string): Promise<void> {
	const db = drizzle({ client: createClient({ url }) });
	await migrate(db, { migrationsFolder: CONTROL_MIGRATIONS });
}

export async function runAppMigrations(url: string): Promise<void> {
	const db = drizzle({ client: createClient({ url }) });
	await migrate(db, { migrationsFolder: APP_MIGRATIONS });
}

/**
 * Stop when control.db still holds credit cards, from before they moved into each user's own store.
 *
 * The control migrations drop those tables, and the code that used to move the rows would put them in tables
 * nothing reads any more, so v1.11.0 is the last version that can carry them over.
 */
async function refuseOldControlCards(url: string): Promise<void> {
	const client = createClient({ url });
	let cards = 0;
	try {
		const rs = await client.execute("SELECT count(*) AS n FROM cards");
		cards = Number(rs.rows[0]?.n ?? 0);
	} catch {
		// no such table: a fresh install, or one that has moved them
	} finally {
		client.close();
	}
	if (cards > 0)
		throw new Error(
			"This data still keeps its credit cards in control.db, from before 2026-08-18. Start v1.11.0 once so it can move them, then start this version. Nothing was changed.",
		);
}

/**
 * Latch first-run setup shut on an install that already has users.
 *
 * The latch is normally written by the setup route itself, but an install created before that route
 * existed (or seeded via `scripts/create-user.ts`) has users and no latch — and would therefore re-open
 * the unauthenticated create-an-admin endpoint if its accounts were ever all deleted. Backfilling here
 * closes that for every upgraded install. No users means a genuinely fresh install: leave setup open.
 */
async function latchSetupIfUsersExist(url: string): Promise<boolean> {
	const client = createClient({ url });
	try {
		const users = await client.execute("SELECT count(*) AS n FROM user");
		if (Number(users.rows[0]?.n ?? 0) === 0) return false;
		const res = await client.execute({
			sql: "INSERT OR IGNORE INTO install_meta (key, value) VALUES (?, ?)",
			args: ["setup_completed_at", new Date().toISOString()],
		});
		return res.rowsAffected > 0;
	} catch {
		// pre-migration schema (no install_meta / no user table) — nothing to latch
		return false;
	} finally {
		client.close();
	}
}

/** Migrate control.db, then fan out over every users/<uid>/app.db under dataDir. Idempotent. */
export async function migrateAll(opts: { dataDir: string }): Promise<void> {
	const controlUrl = `file:${opts.dataDir}/control.db`;

	await refuseOldControlCards(controlUrl);
	await runControlMigrations(controlUrl);
	const usersDir = `${opts.dataDir}/users`;
	let uids: string[] = [];
	try {
		uids = readdirSync(usersDir, { withFileTypes: true })
			.filter((d) => d.isDirectory())
			.map((d) => d.name);
	} catch {
		// no users dir yet — control-only is fine on first run
	}
	for (const uid of uids) {
		await runAppMigrations(`file:${usersDir}/${uid}/app.db`);
	}

	// After the control migration, so `install_meta` is guaranteed to exist.
	if (await latchSetupIfUsersExist(controlUrl)) {
		console.log(
			"[migrate] existing users found — first-run setup latched shut",
		);
	}
}

/** Create a user's private dir, migrate their app.db, and seed default categories + rules. Idempotent. */
export async function provisionUserApp(uid: string): Promise<void> {
	const dir = anchoredDataDir();
	const url = `file:${dir}/users/${uid}/app.db`;
	mkdirSync(`${dir}/users/${uid}/raw`, { recursive: true });
	await runAppMigrations(url);
	await seedAppDefaults(url);
}

/** Delete a user's private dir (app.db, analytics.duckdb, raw). Irreversible. */
export function deprovisionUserApp(uid: string): void {
	rmSync(`${anchoredDataDir()}/users/${uid}`, { recursive: true, force: true });
}
