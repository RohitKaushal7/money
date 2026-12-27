import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { migrateUpTo } from "./testing/migrate-to";

process.env.SKIP_ENV_VALIDATION = "1";
const { migrateAll } = await import("./migrate");

const root = mkdtempSync(join(tmpdir(), "money-control-cards-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const hasTable = async (url: string, table: string) => {
	const c = createClient({ url });
	const rs = await c.execute({
		sql: "SELECT count(*) AS n FROM sqlite_master WHERE name = ?",
		args: [table],
	});
	c.close();
	return Number(rs.rows[0]?.n) > 0;
};

/** A data dir whose control.db is from when cards lived in it, with one user. */
async function oldInstall(name: string, cards: string[]) {
	const dataDir = join(root, name);
	mkdirSync(join(dataDir, "users", "u1"), { recursive: true });
	const control = `file:${dataDir}/control.db`;
	await migrateUpTo(
		"control",
		control,
		"0003_wandering_thaddeus_ross",
		dataDir,
	);
	const c = createClient({ url: control });
	for (const card of cards)
		await c.execute({
			sql: "INSERT INTO cards (name) VALUES (?)",
			args: [card],
		});
	c.close();
	return { dataDir, control, app: join(dataDir, "users", "u1", "app.db") };
}

test("cards still in control.db stop the migration before it touches anything", async () => {
	const { dataDir, control, app } = await oldInstall("with-cards", ["Card A"]);
	await expect(migrateAll({ dataDir })).rejects.toThrow("v1.11.0");
	const c = createClient({ url: control });
	const rs = await c.execute("SELECT name FROM cards");
	expect(rs.rows.map((r) => r.name)).toEqual(["Card A"]);
	c.close();
	expect(existsSync(app)).toBe(false);
});

test("an old install without cards migrates", async () => {
	const { dataDir, control, app } = await oldInstall("no-cards", []);
	await migrateAll({ dataDir });
	expect(await hasTable(control, "cards")).toBe(false);
	expect(await hasTable(`file:${app}`, "banks")).toBe(true);
});

test("a fresh install migrates, and so does one already migrated", async () => {
	const dataDir = join(root, "fresh");
	mkdirSync(dataDir);
	await migrateAll({ dataDir });
	await migrateAll({ dataDir });
	expect(await hasTable(`file:${dataDir}/control.db`, "user")).toBe(true);
});
