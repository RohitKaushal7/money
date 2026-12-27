import { beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-cards-router-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const { banks, cards, changeLog, recurringExpenses } = await import(
	"@money/db"
);
const { provisionUserApp } = await import("@money/db/migrate");
const { istToday } = await import("@money/shared/notifications");
const { eq } = await import("drizzle-orm");
const { appRouter } = await import("./routers/index");
const { appDbFor, controlDb } = await import("./db");
const { logError } = await import("./log-error");
const { migrateLiveControlDb } = await import("./testing/control-db");

const clientFor = (uid: string) =>
	createRouterClient(appRouter, {
		context: {
			session: { user: { id: uid, role: "admin" } },
			controlDb: controlDb(),
			unlockToken: null,
			via: undefined,
			batchId: undefined,
		} as unknown as Context,
	});
const client = clientFor("cards-u");
const db = () => appDbFor("cards-u");

beforeAll(async () => {
	await migrateLiveControlDb();
	await provisionUserApp("cards-u");
	await provisionUserApp("cards-other");
});
beforeEach(async () => {
	for (const t of [cards, banks, recurringExpenses, changeLog])
		await db().delete(t);
});

const rowOf = async (id: string) => {
	const [row] = await db()
		.select()
		.from(cards)
		.where(eq(cards.id, Number(id)));
	return row;
};
const lastChange = async () => (await client.changes.list({ limit: 1 }))[0];

describe("cards.add", () => {
	test("needs nothing but a name", async () => {
		const c = await client.cards.add({ name: "  Card A " });
		expect(c).toMatchObject({ name: "Card A", uses: [], inUse: false });
		expect(c.fee.amount).toBeNull();
	});

	test("keeps everything it is given, words cleaned", async () => {
		const c = await client.cards.add({
			name: "Card A",
			last4: "1234",
			why: "For fuel",
			verdict: "unsure",
			usage: "rare",
			uses: [
				{
					words: ["Fuel ", "fuel", "Petrol"],
					kind: "good",
					gets: "4%",
					condition: " ",
					starred: true,
				},
				{ words: ["rent"], kind: "bad", gets: null },
			],
			notes: "line one\nline two",
			billDay: 12,
			dueDay: 1,
			opened: "2023-11",
			annualFee: 590,
			feeWaiver: "spend 2L",
		});
		expect(c).toMatchObject({
			last4: "1234",
			notes: "line one\nline two",
			opened: "2023-11",
			fee: { amount: 590, fromPlan: false },
		});
		expect(c.uses).toEqual([
			{ words: ["fuel", "petrol"], kind: "good", gets: "4%", starred: true },
			{ words: ["rent"], kind: "bad" },
		]);
		expect(c.dates.nextBill).toMatch(/-12$/);
	});

	test("refuses what can't be right", async () => {
		await client.cards.add({ name: "Card A" });
		await expect(client.cards.add({ name: " " })).rejects.toThrow();
		await expect(client.cards.add({ name: "card a" })).rejects.toMatchObject({
			code: "CONFLICT",
		});
		const tomorrow = new Date(Date.now() + 2 * 86_400_000)
			.toISOString()
			.slice(0, 10);
		const use = (o: object) => ({
			uses: [{ words: ["fuel"], kind: "good" as const, ...o }],
		});
		for (const bad of [
			use({ words: ["x".repeat(41)] }),
			use({ words: ["!!"] }),
			use({ kind: "bad", starred: true }),
			{ opened: "2999" },
			{ opened: tomorrow },
			{ opened: "2023-02-30" },
			{ closedOn: tomorrow },
			{ billDay: 32 },
			{ dueDay: 0 },
			{ annualFee: -1 },
			{ ownLimit: -1 },
		])
			await expect(
				client.cards.add({ name: "Card B", ...bad }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(await db().select().from(cards)).toHaveLength(1);
	});

	test("a whole card number is refused and kept nowhere", async () => {
		const number = "4111111111111111";
		const error = await client.cards
			.add({ name: "Card N", last4: number })
			.catch((e: unknown) => e as Error);
		expect((error as Error).message + JSON.stringify(error)).not.toContain(
			"4111",
		);
		expect(JSON.stringify(await db().select().from(changeLog))).not.toContain(
			"4111",
		);
		const printed: string[] = [];
		const spy = spyOn(console, "error").mockImplementation((...a) => {
			printed.push(a.join(" "));
		});
		logError("[rpc]", error, { last4: number, notes: "4111 1111 1111 1111" });
		spy.mockRestore();
		expect(printed.join("\n")).not.toContain("4111");
	});
});

describe("banks", () => {
	test("a bank's name finds it in any case, or makes it", async () => {
		const a = await client.cards.add({ name: "Card A", bank: "Bank One" });
		const b = await client.cards.add({ name: "Card B", bank: " bank one " });
		expect(a.bankId).toBeDefined();
		expect(b.bankId).toBe(a.bankId as string);
		const cleared = await client.cards.update({
			id: Number(b.id),
			bank: null,
		});
		expect(cleared?.bankId).toBeUndefined();
		expect((await client.cards.list()).banks).toEqual([
			{ id: a.bankId as string, name: "Bank One" },
		]);
	});

	test("its limit is shared, and a taken name is refused", async () => {
		const a = await client.cards.add({ name: "Card A", bank: "Bank One" });
		await client.cards.add({ name: "Card B", bank: "Bank One" });
		await client.cards.add({ name: "Card C", bank: "Bank Two" });
		const id = Number(a.bankId);
		expect(
			await client.banks.update({ id, creditLimit: 300000 }),
		).toMatchObject({ name: "Bank One", creditLimit: 300000 });
		expect((await client.cards.list()).limits).toEqual({
			total: 300000,
			known: 1,
			of: 2,
		});
		await expect(
			client.banks.update({ id, name: "BANK TWO" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(
			(await client.banks.update({ id, creditLimit: null }))?.creditLimit,
		).toBeUndefined();
		expect(await client.banks.update({ id: 9999, name: "X" })).toBeNull();
	});

	test("one with a card in it, even a closed one, can't be removed", async () => {
		const a = await client.cards.add({
			name: "Card A",
			bank: "Bank One",
			closedOn: "2026-01-01",
		});
		const id = Number(a.bankId);
		await expect(client.banks.remove({ id })).rejects.toThrow(/Card A/);
		await client.cards.update({ id: Number(a.id), bank: "" });
		expect(await client.banks.remove({ id })).toEqual({ ok: true });
	});
});

describe("cards.update", () => {
	test("changes only what it is given", async () => {
		const a = await client.cards.add({
			name: "Card A",
			bank: "Bank One",
			notes: "keep me",
			uses: [{ words: ["fuel"], kind: "good" }],
			billDay: 12,
			annualFee: 0,
		});
		const b = await client.cards.update({ id: Number(a.id), why: "Free" });
		expect(b).toEqual({ ...a, why: "Free" });
		const c = await client.cards.update({
			id: Number(a.id),
			uses: [{ words: ["rent"], kind: "bad" }],
			billDay: null,
			notes: "",
		});
		expect(c?.uses).toEqual([{ words: ["rent"], kind: "bad" }]);
		expect(c?.billDay).toBeUndefined();
		expect(c?.notes).toBeUndefined();
		expect(await client.cards.update({ id: 9999, why: "x" })).toBeNull();
	});

	test("keeps its own name in another case, but not someone else's", async () => {
		const a = await client.cards.add({ name: "Card A" });
		await client.cards.add({ name: "Card B" });
		const id = Number(a.id);
		expect((await client.cards.update({ id, name: "CARD A" }))?.name).toBe(
			"CARD A",
		);
		await expect(
			client.cards.update({ id, name: "card b" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	test("its fee can be one expense in Plan, and no other card's", async () => {
		const fee = await client.plan.addRecurring({
			name: "Card A fee",
			amount: 10,
			currency: "USD",
			cadence: "yearly",
			startDate: "2023-11-14",
		});
		await client.currency.upsert({ code: "USD", symbol: "$", enabled: true });
		await client.currency.setRate({ code: "USD", rateToInr: 80 });
		const a = await client.cards.add({
			name: "Card A",
			feeExpenseId: Number(fee.id),
		});
		expect(a.fee).toMatchObject({ amount: 800, fromPlan: true });
		expect(a.fee.renewsOn).toMatch(/-11-14$/);
		await expect(
			client.cards.add({ name: "Card B", feeExpenseId: Number(fee.id) }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(
			client.cards.add({ name: "Card B", feeExpenseId: 9999 }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });

		const closed = await client.cards.update({
			id: Number(a.id),
			closedOn: istToday(),
		});
		expect(closed?.feeStillRunning).toBe(true);
	});
});

describe("cards.remove", () => {
	test("is refused while Plan still points at the card", async () => {
		const a = await client.cards.add({ name: "Card A" });
		const id = Number(a.id);
		const phone = await client.plan.addRecurring({
			name: "Phone",
			amount: 1,
			paidWith: "Card A",
		});
		await expect(client.cards.remove({ id })).rejects.toThrow(/Phone/);
		await client.plan.updateRecurring({
			id: Number(phone.id),
			paidWith: "UPI",
		});

		await client.cards.update({ id, feeExpenseId: Number(phone.id) });
		await expect(client.cards.remove({ id })).rejects.toThrow(/fee/);
		await client.cards.update({ id, feeExpenseId: null });
		expect(await client.cards.remove({ id })).toEqual({ ok: true });
	});

	test("is refused when an expense only names the card", async () => {
		await client.plan.addRecurring({
			name: "Phone",
			amount: 1,
			paidWith: "Card A",
		});
		const a = await client.cards.add({ name: "Card A" });
		await expect(client.cards.remove({ id: Number(a.id) })).rejects.toThrow(
			/Phone/,
		);
	});
});

describe("undo", () => {
	test("brings back the exact notes and lines an edit replaced", async () => {
		const a = await client.cards.add({
			name: "Card A",
			bank: "Bank One",
			notes: "first\nsecond",
			uses: [
				{ words: ["fuel"], kind: "good", gets: "4%", starred: true },
				{ words: ["dining"], kind: "good" },
				{ words: ["rent"], kind: "bad" },
			],
		});
		const before = await rowOf(a.id);
		await client.cards.update({
			id: Number(a.id),
			notes: "rewritten",
			uses: [{ words: ["fuel"], kind: "good" }],
		});
		await client.changes.undo({ id: (await lastChange())?.id ?? 0 });
		expect(await rowOf(a.id)).toEqual(before as never);
	});

	test("undoes an add, a delete and a bank's limit", async () => {
		const a = await client.cards.add({ name: "Card A", bank: "Bank One" });
		await client.changes.undo({ id: (await lastChange())?.id ?? 0 });
		expect(await rowOf(a.id)).toBeUndefined();

		const b = await client.cards.add({ name: "Card B", bank: "Bank One" });
		await client.cards.remove({ id: Number(b.id) });
		await client.changes.undo({ id: (await lastChange())?.id ?? 0 });
		expect((await rowOf(b.id))?.name).toBe("Card B");

		await client.banks.update({ id: Number(b.bankId), creditLimit: 5 });
		await client.changes.undo({ id: (await lastChange())?.id ?? 0 });
		expect((await client.cards.list()).banks[0]?.creditLimit).toBeUndefined();
	});

	test("an added card Plan now points at isn't undone from under it", async () => {
		const a = await client.cards.add({ name: "Card A" });
		const added = (await lastChange())?.id ?? 0;
		const phone = await client.plan.addRecurring({
			name: "Phone",
			amount: 1,
			paidWith: "Card A",
		});
		await expect(client.changes.undo({ id: added })).rejects.toMatchObject({
			code: "CONFLICT",
			message: expect.stringContaining("Phone"),
		});
		const [still] = await client.plan.recurring();
		expect(still?.paidWith).toBe("Card A");

		await client.plan.updateRecurring({
			id: Number(phone.id),
			paidWith: "UPI",
		});
		expect(await client.changes.undo({ id: added })).toEqual({ ok: true });
		expect(await rowOf(a.id)).toBeUndefined();
	});

	test("a deleted card whose name is in use again stays deleted, with a reason", async () => {
		const a = await client.cards.add({ name: "Card A" });
		await client.cards.remove({ id: Number(a.id) });
		const deleted = (await lastChange())?.id ?? 0;
		const again = await client.cards.add({ name: "Card A" });
		await expect(client.changes.undo({ id: deleted })).rejects.toMatchObject({
			code: "CONFLICT",
			message: expect.stringContaining("in use again"),
		});
		expect((await client.cards.list()).cards.map((c) => c.id)).toEqual([
			again.id,
		]);
		// not marked undone: it can still be undone once the name is free
		await client.cards.update({ id: Number(again.id), name: "Card B" });
		expect(await client.changes.undo({ id: deleted })).toEqual({ ok: true });
	});
});

describe("reading", () => {
	test("find: the shared groups, with names", async () => {
		await client.cards.add({
			name: "Card A",
			billDay: 12,
			dueDay: 1,
			verdict: "close",
			uses: [{ words: ["insurance"], kind: "good", starred: true }],
		});
		await client.cards.add({
			name: "Card B",
			uses: [{ words: ["insurance"], kind: "bad" }],
		});
		await client.cards.add({ name: "Card C" });
		const r = await client.cards.find({ query: "car insurance" });
		expect(r.pick).toMatchObject([{ name: "Card A", closing: true }]);
		expect(r.pick[0]?.payBy).toMatch(/-01$/);
		expect(r.nothing).toMatchObject([{ name: "Card B", closing: false }]);
		expect(r.notNoted).toMatchObject([{ name: "Card C" }]);
	});

	test("list: what to look at, from the same data", async () => {
		const a = await client.cards.add({ name: "Card A", annualFee: 500 });
		const r = await client.cards.list();
		expect(r.today).toBe(istToday());
		expect(r.review).toEqual([
			{ cardId: a.id, reason: "unused", closeBy: null, closeByPassed: false },
		]);
	});

	test("one user never sees or changes another's cards", async () => {
		const other = clientFor("cards-other");
		const a = await client.cards.add({ name: "Card A", bank: "Bank One" });
		expect(await other.cards.list()).toMatchObject({ cards: [], banks: [] });
		expect(
			await other.cards.update({ id: Number(a.id), name: "Mine" }),
		).toBeNull();
		await other.cards.remove({ id: Number(a.id) });
		expect((await rowOf(a.id))?.name).toBe("Card A");
	});
});
