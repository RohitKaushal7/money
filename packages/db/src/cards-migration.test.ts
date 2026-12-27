import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Client, createClient } from "@libsql/client";
import { migrateUpTo } from "./testing/migrate-to";

process.env.SKIP_ENV_VALIDATION = "1";
const { runAppMigrations } = await import("./migrate");

const dir = mkdtempSync(join(tmpdir(), "money-cards-"));
const url = `file:${join(dir, "app.db")}`;
let db: Client;
afterAll(() => {
	db?.close();
	rmSync(dir, { recursive: true, force: true });
});

/** Every text put into the old tables, by the card it belongs to. None of it may go missing. */
const kept: [string, string][] = [];
const keep = (card: string, text: string) => {
	kept.push([card, text]);
	return text;
};

beforeAll(async () => {
	await migrateUpTo("app", url, "0019_cards_in_your_words", dir);
	db = createClient({ url });
	const card = (cols: Record<string, string | number | null>) =>
		db.execute({
			sql: `INSERT INTO cards (${Object.keys(cols).join(", ")}) VALUES (${Object.keys(
				cols,
			)
				.map(() => "?")
				.join(", ")})`,
			args: Object.values(cols),
		});
	await card({
		id: 1,
		name: "Card A",
		network: keep("Card A", "Visa or RuPay"),
		issuer: keep("Card A", "Bank One (with a partner)"),
		variant: keep("Card A", "Card A Gold"),
		tier: keep("Card A", "top"),
		is_ltf: 1,
		annual_fee: 500,
		joining_fee: 750,
		fee_waiver_condition: keep("Card A", "lifetime free"),
		forex_markup_text: keep("Card A", "3.5% + GST"),
		vintage_year: 2022,
		last_updated: keep("Card A", "2026-06-03"),
		terms_effective: keep("Card A", "2025-01-06"),
		confidence: keep("Card A", "medium-high"),
	});
	await card({
		id: 2,
		name: "Paid Card",
		annual_fee: 500,
		fee_waiver_condition: keep("Paid Card", "spend 2L a year"),
		fee_waiver_spend: 200000,
		forex_markup: 0.02,
		vintage_year: 2023,
	});
	await card({ id: 3, name: "Dormant", status: "dormant", active: 0 });
	await card({ id: 4, name: "Closed", status: "closed", active: 0 });
	await card({ id: 5, name: "Bare" });

	const extras = (id: number, card: string, cols: Record<string, unknown>) => {
		const walk = (v: unknown): void => {
			if (typeof v === "string") keep(card, v);
			else if (v && typeof v === "object") Object.values(v).forEach(walk);
		};
		Object.values(cols).forEach(walk);
		return db.execute({
			sql: `INSERT INTO card_extras (card_id, ${Object.keys(cols).join(", ")}) VALUES (${id}, ${Object.keys(
				cols,
			)
				.map(() => "?")
				.join(", ")})`,
			args: Object.values(cols).map((v) => JSON.stringify(v)),
		});
	};
	await extras(1, "Card A", {
		best_for: ["fuel, always", "flights (7%)"],
		avoid_for: ["rent — ~1% fee"],
		gotchas: ['Says "capped" at 1,500; it\'s per cycle'],
		exclusions: [
			{ category: "wallet loads", earns_reward: false, note: "1% fee" },
			{ category: "gold", earns_reward: false },
		],
		milestones: [
			{ threshold: 10000, window: "monthly", benefit: "a cinema ticket" },
		],
		lounge: {
			domestic: { visits: 2, condition: "after 50k" },
			international: null,
		},
		redemption: ["statement credit"],
		sources: [{ url: "https://example.com/terms", official: true }],
	});
	await extras(2, "Paid Card", {
		exclusions: ["insurance", "education"],
		milestones: [],
		lounge: "two a quarter",
	});

	await db.execute(`INSERT INTO card_reward_rules
		(card_id, category, rate, rate_text, cap, cap_text, condition, reward_type, reward_currency, point_value, is_exclusion, is_base, notes) VALUES
		(1, 'base', 0.01, '${keep("Card A", "1% flat")}', NULL, NULL, NULL, '${keep("Card A", "cashback")}', '${keep("Card A", "statement money")}', NULL, 0, 1, NULL),
		(1, 'dining', 0.1, NULL, 1500, NULL, '${keep("Card A", "min txn 249")}', NULL, NULL, NULL, 0, 0, '${keep("Card A", "since April")}'),
		(1, 'fuel', NULL, NULL, NULL, NULL, '${keep("Card A", "surcharge waived")}', NULL, NULL, NULL, 1, 0, NULL),
		(2, 'travel', NULL, NULL, NULL, '${keep("Paid Card", "25,000 points a month")}', NULL, 'points', NULL, 0.25, 0, 0, NULL)`);
	await db.execute(`INSERT INTO card_assignments (purpose, card_id, note) VALUES
		('${keep("Card A", "Lounge")}', 1, '${keep("Card A", "main one")}'), ('${keep("Paid Card", "Movies")}', 2, NULL)`);
	await db.execute(
		"INSERT INTO card_spend_profile (category, monthly_amount) VALUES ('fuel', 2000)",
	);
	await db.execute(`INSERT INTO recurring_expenses (id, name, amount, paid_with) VALUES
		(1, 'a', 1, 'card a'), (2, 'b', 1, '  Card A '), (3, 'c', 1, 'UPI'), (4, 'd', 1, NULL)`);

	// Only as far as the carry-over; the last test takes the next step.
	await migrateUpTo("app", url, "0020_drop_old_card_tables", dir);
	// A connection from before the migration can still answer with the old columns.
	db.close();
	db = createClient({ url });
});

const row = async (name: string) => {
	const rs = await db.execute({
		sql: "SELECT * FROM cards WHERE name = ?",
		args: [name],
	});
	return rs.rows[0] as Record<string, string | number | null>;
};

test("every old text is in its card's notes", async () => {
	expect(kept.length).toBeGreaterThan(30);
	for (const [name, text] of kept)
		expect(String((await row(name)).notes)).toContain(text);
});

test("the notes read as notes", async () => {
	const notes = String((await row("Card A")).notes);
	expect(notes).toStartWith("Facts\n- Issuer: Bank One (with a partner)\n");
	expect(notes).toContain("- Lifetime free\n- List fee: 500");
	expect(notes).toContain("- everything else: 1% flat");
	expect(notes).toContain("- dining: 10.0% · cap 1500");
	expect(notes).toContain("- fuel: nothing · surcharge waived");
	expect(notes).toContain("- domestic: visits: 2, condition: after 50k");
	expect(notes).toContain("official: yes");
	expect(notes).not.toMatch(/null|undefined/);
	expect(String((await row("Paid Card")).notes)).toContain("point worth 0.25");
	expect((await row("Bare")).notes).toBeNull();
});

test("facts land in their new columns", async () => {
	expect(await row("Card A")).toMatchObject({
		id: 1,
		opened: "2022",
		annual_fee: 0,
		fee_waiver: null,
		closed_on: null,
		usage: null,
		bank_id: null,
	});
	expect(await row("Paid Card")).toMatchObject({
		annual_fee: 500,
		fee_waiver: "spend 2L a year",
	});
	expect(await row("Dormant")).toMatchObject({
		usage: "unused",
		closed_on: null,
	});
	expect((await row("Closed")).closed_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	expect(await row("Bare")).toMatchObject({ uses: "[]", annual_fee: null });
});

test("a purpose becomes a starred line", async () => {
	expect(JSON.parse(String((await row("Card A")).uses))).toEqual([
		{ words: ["lounge"], kind: "good", condition: "main one", starred: true },
	]);
	expect(JSON.parse(String((await row("Paid Card")).uses))).toEqual([
		{ words: ["movies"], kind: "good", starred: true },
	]);
});

test("Paid with links where it names a card, and stays text where it doesn't", async () => {
	const rs = await db.execute(
		"SELECT paid_with, paid_card_id FROM recurring_expenses ORDER BY id",
	);
	expect(rs.rows.map((r) => [r.paid_with, r.paid_card_id])).toEqual([
		[null, 1],
		[null, 1],
		["UPI", null],
		[null, null],
	]);
});

test("0020 drops the old tables and columns, and every card keeps everything else", async () => {
	const kept =
		"SELECT id, name, bank_id, last4, why, verdict, usage, uses, notes, own_limit, bill_day, due_day, opened, annual_fee, fee_waiver, fee_expense_id, closed_on, created_at, updated_at FROM cards ORDER BY id";
	const before = (await db.execute(kept)).rows;
	const expenses = "SELECT * FROM recurring_expenses ORDER BY id";
	const paid = (await db.execute(expenses)).rows;
	expect(before).toHaveLength(5);

	await runAppMigrations(url);
	db.close();
	db = createClient({ url });

	expect((await db.execute(kept)).rows).toEqual(before);
	expect((await db.execute(expenses)).rows).toEqual(paid);
	const cols = await db.execute("PRAGMA table_info(cards)");
	expect(cols.rows.map((c) => c.name).sort()).toEqual(
		(/SELECT (.+) FROM/.exec(kept)?.[1] ?? "").split(", ").sort(),
	);
	const tables = await db.execute(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'card%'",
	);
	expect(tables.rows.map((t) => t.name)).toEqual(["cards"]);
	expect((await db.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
});
