import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-plan-router-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const { provisionUserApp } = await import("@money/db/migrate");
const { appRouter } = await import("./routers/index");
const { appDbFor, controlDb } = await import("./db");
const { cards, recurringExpenses } = await import("@money/db");
const { eq } = await import("drizzle-orm");
const { migrateLiveControlDb } = await import("./testing/control-db");

const client = createRouterClient(appRouter, {
	context: {
		session: { user: { id: "plan-u" } },
		controlDb: controlDb(),
		unlockToken: null,
		via: undefined,
		batchId: undefined,
	} as unknown as Context,
});

beforeAll(async () => {
	// Payment history reads the currency rates, which live in the control DB.
	await migrateLiveControlDb();
	await provisionUserApp("plan-u");
});

describe("plan.updateRecurring", () => {
	test("a partial edit leaves the stored cadence alone", async () => {
		const added = await client.plan.addRecurring({
			name: "Insurance",
			amount: 12000,
			cadence: "quarterly",
		});
		expect(added.cadence).toBe("quarterly");

		const updated = await client.plan.updateRecurring({
			id: Number(added.id),
			amount: 15000,
		});
		expect(updated?.amount).toBe(15000);
		expect(updated?.cadence).toBe("quarterly");
	});

	test("addRecurring still defaults cadence to monthly", async () => {
		const added = await client.plan.addRecurring({ name: "Rent", amount: 1 });
		expect(added.cadence).toBe("monthly");
	});
});

describe("plan investment amounts", () => {
	const base = { name: "Bond", type: "bond", incomeClass: "income" } as const;

	test("a negative currentValue or expectedMonthlyInterest is refused, on add and on edit", async () => {
		await expect(
			client.plan.addInvestment({ ...base, currentValue: -1 }),
		).rejects.toThrow(/Input validation failed/);
		await expect(
			client.plan.addInvestment({ ...base, expectedMonthlyInterest: -5 }),
		).rejects.toThrow(/Input validation failed/);
		const added = await client.plan.addInvestment({ ...base, currentValue: 0 });
		await expect(
			client.plan.updateInvestment({ id: Number(added.id), currentValue: -10 }),
		).rejects.toThrow(/Input validation failed/);
		await expect(
			client.plan.updateInvestment({
				id: Number(added.id),
				expectedMonthlyInterest: -0.5,
			}),
		).rejects.toThrow(/Input validation failed/);
	});

	test("null still clears expectedMonthlyInterest", async () => {
		const added = await client.plan.addInvestment({
			...base,
			expectedMonthlyInterest: 90,
		});
		const cleared = await client.plan.updateInvestment({
			id: Number(added.id),
			expectedMonthlyInterest: null,
		});
		expect(cleared?.expectedMonthlyInterest).toBeUndefined();
	});

	test("the list description gives the same fallback as the edit tools", async () => {
		const { mcpMetaOf } = await import("./mcp/meta");
		const list = mcpMetaOf(appRouter.plan.investments)?.description ?? "";
		expect(list).toContain(
			"coverage and wealth use annualRate × (currentValue, or principal if there is no currentValue) ÷ 12; the Reconcile view's expected interest uses principal × annualRate ÷ 12",
		);
	});
});

describe("plan dates", () => {
	const base = { name: "FD", type: "fd", incomeClass: "income" } as const;

	test("only a real YYYY-MM-DD day is stored; any other form is refused", async () => {
		for (const maturityDate of [
			"27-11-2027",
			"31/07/2027",
			"27-11-27",
			"2027-02-30",
		]) {
			await expect(
				client.plan.addInvestment({ ...base, maturityDate }),
			).rejects.toThrow(/Input validation failed/);
		}
		const added = await client.plan.addInvestment({
			...base,
			maturityDate: "2027-11-27",
		});
		expect(added.maturityDate).toBe("2027-11-27");
		await expect(
			client.plan.addRecurring({
				name: "Rent",
				amount: 1,
				endDate: "1/1/2027",
			}),
		).rejects.toThrow(/Input validation failed/);
	});

	test("an empty string clears a stored date", async () => {
		const added = await client.plan.addInvestment({
			...base,
			maturityDate: "2027-11-27",
		});
		const cleared = await client.plan.updateInvestment({
			id: Number(added.id),
			maturityDate: "",
		});
		expect(cleared?.maturityDate).toBeUndefined();

		const exp = await client.plan.addRecurring({
			name: "Gym",
			amount: 1,
			startDate: "2026-01-01",
			endDate: "",
		});
		expect(exp.startDate).toBe("2026-01-01");
		expect(exp.endDate).toBeUndefined();
	});
});

describe("recurring paidWith", () => {
	test("free text, trimmed; a partial edit leaves it; empty or null clears it", async () => {
		const exp = await client.plan.addRecurring({
			name: "Streaming",
			amount: 199,
			paidWith: "  HDFC Swiggy ",
		});
		expect(exp.paidWith).toBe("HDFC Swiggy");

		const priced = await client.plan.updateRecurring({
			id: Number(exp.id),
			amount: 249,
		});
		expect(priced?.paidWith).toBe("HDFC Swiggy");

		const emptied = await client.plan.updateRecurring({
			id: Number(exp.id),
			paidWith: "   ",
		});
		expect(emptied?.paidWith).toBeUndefined();

		await client.plan.updateRecurring({ id: Number(exp.id), paidWith: "UPI" });
		const nulled = await client.plan.updateRecurring({
			id: Number(exp.id),
			paidWith: null,
		});
		expect(nulled?.paidWith).toBeUndefined();
	});
});

describe("plan recurring remind", () => {
	test("defaults to true, can be switched off, and a partial edit keeps it", async () => {
		const added = await client.plan.addRecurring({
			name: "Remind probe",
			amount: 100,
		});
		expect(added.remind).toBe(true);

		const off = await client.plan.updateRecurring({
			id: Number(added.id),
			remind: false,
		});
		expect(off?.remind).toBe(false);

		const priced = await client.plan.updateRecurring({
			id: Number(added.id),
			amount: 150,
		});
		expect(priced?.amount).toBe(150);
		expect(priced?.remind).toBe(false);
	});
});

describe("plan notes and colour", () => {
	test("an expense keeps a note and a picked colour; a partial edit leaves both; null clears", async () => {
		const exp = await client.plan.addRecurring({
			name: "Claude Max",
			amount: 100,
			notes: "  Max 5x plan ",
			color: "plum",
		});
		expect(exp.notes).toBe("Max 5x plan");
		expect(exp.color).toBe("plum");

		const priced = await client.plan.updateRecurring({
			id: Number(exp.id),
			amount: 200,
		});
		expect(priced?.notes).toBe("Max 5x plan");
		expect(priced?.color).toBe("plum");

		const cleared = await client.plan.updateRecurring({
			id: Number(exp.id),
			notes: "",
			color: null,
		});
		expect(cleared?.notes).toBeUndefined();
		expect(cleared?.color).toBeUndefined();
	});

	test("a colour the app doesn't know is refused", async () => {
		await expect(
			client.plan.addRecurring({
				name: "Bad colour",
				amount: 1,
				// @ts-expect-error — not one of the ITEM_COLORS keys
				color: "fuchsia",
			}),
		).rejects.toThrow();
	});

	test("a holding takes the same two fields", async () => {
		const inv = await client.plan.addInvestment({
			name: "HDFC FD",
			type: "fd",
			incomeClass: "income",
			notes: "5 yr, quarterly payout",
			color: "teal",
		});
		expect(inv.notes).toBe("5 yr, quarterly payout");
		expect(inv.color).toBe("teal");
	});
});

describe("recurring payment history", () => {
	const today = new Date().toISOString().slice(0, 10);
	const yearsAgo = (n: number) =>
		`${Number(today.slice(0, 4)) - n}${today.slice(4)}`;

	async function insurance() {
		const added = await client.plan.addRecurring({
			name: "Car insurance",
			amount: 25000,
			cadence: "yearly",
			startDate: yearsAgo(2),
		});
		return Number(added.id);
	}

	test("with nothing written down, every payment so far is an estimate at today's price", async () => {
		const id = await insurance();
		const h = await client.plan.payments({ expenseId: id });
		expect(h.entries.map((e) => e.status)).toEqual([
			"estimated",
			"estimated",
			"estimated",
		]);
		expect(h.total).toBe(75000);
	});

	test("a new price applies from now on: payments due since the expense was added keep the price they were drawn at", async () => {
		const id = await insurance();
		// Added 18 months ago: the first payment was back-filled, the later two fell due while tracked.
		const created = new Date(`${yearsAgo(1)}T00:00:00Z`);
		created.setUTCMonth(created.getUTCMonth() - 6);
		await appDbFor("plan-u")
			.update(recurringExpenses)
			.set({ createdAt: created })
			.where(eq(recurringExpenses.id, id));

		await client.plan.updateRecurring({ id, amount: 6500 });
		const h = await client.plan.payments({ expenseId: id });
		expect(h.entries.map((e) => [e.amount, e.status, !!e.id])).toEqual([
			[6500, "estimated", false],
			[25000, "estimated", true],
			[25000, "estimated", true],
		]);
		expect(h.total).toBe(56500);
	});

	test("a price fixed right after adding re-prices the back-filled estimates", async () => {
		const id = await insurance();
		await client.plan.updateRecurring({ id, amount: 2500 });
		const h = await client.plan.payments({ expenseId: id });
		expect(h.entries.map((e) => e.amount)).toEqual([2500, 2500, 2500]);
		expect(h.entries.every((e) => e.id === undefined)).toBe(true);
		// An edit that leaves the price alone freezes nothing.
		const other = await insurance();
		await client.plan.updateRecurring({ id: other, name: "Bike insurance" });
		const h2 = await client.plan.payments({ expenseId: other });
		expect(h2.entries.every((e) => e.id === undefined)).toBe(true);
	});

	test("writing payments down makes the total what was actually paid", async () => {
		const id = await insurance();
		const h0 = await client.plan.payments({ expenseId: id });
		const [first, second, third] = h0.entries;
		await client.plan.setPayment({
			expenseId: id,
			dueDate: first?.dueDate,
			date: first?.date as string,
			amount: 25000,
		});
		await client.plan.setPayment({
			expenseId: id,
			dueDate: second?.dueDate,
			date: second?.date as string,
			amount: 15000,
			note: "switched insurer",
		});
		const h = await client.plan.setPayment({
			expenseId: id,
			dueDate: third?.dueDate,
			date: third?.date as string,
			amount: 6500,
		});
		expect(h.entries.map((e) => [e.amount, e.status])).toEqual([
			[25000, "paid"],
			[15000, "paid"],
			[6500, "paid"],
		]);
		expect(h.entries[1]?.note).toBe("switched insurer");
		expect(h.total).toBe(46500);
		expect(h.paid).toBe(3);

		// Writing the same scheduled date again edits it rather than adding a second payment.
		const again = await client.plan.setPayment({
			expenseId: id,
			dueDate: third?.dueDate,
			date: third?.date as string,
			amount: 6492,
		});
		expect(again.entries).toHaveLength(3);
		expect(again.total).toBe(46492);
	});

	test("applyToLater re-prices every later payment, skips aside; removing one returns it to an estimate", async () => {
		const added = await client.plan.addRecurring({
			name: "Claude",
			amount: 20,
			currency: "USD",
			cadence: "monthly",
			startDate: `${today.slice(0, 7)}-01`.replace(
				/^(\d{4})/,
				(y) => `${Number(y) - 1}`,
			),
		});
		const id = Number(added.id);
		const h0 = await client.plan.payments({ expenseId: id });
		const n = h0.entries.length;
		const skip = h0.entries[n - 2];
		await client.plan.setPayment({
			expenseId: id,
			dueDate: skip?.dueDate,
			date: skip?.date as string,
			amount: 0,
			status: "skipped",
		});
		const at = h0.entries[n - 5];
		const h = await client.plan.setPayment({
			expenseId: id,
			dueDate: at?.dueDate,
			date: at?.date as string,
			amount: 100,
			applyToLater: true,
		});
		expect(h.entries.slice(-5).map((e) => [e.amount, e.status])).toEqual([
			[100, "paid"],
			[100, "paid"],
			[100, "paid"],
			[0, "skipped"],
			[100, "paid"],
		]);
		expect(h.entries[n - 6]).toMatchObject({ amount: 20, status: "estimated" });
		expect(h.currency).toBe("USD");

		const last = h.entries[n - 1];
		const after = await client.plan.removePayment({
			expenseId: id,
			id: Number(last?.id),
		});
		expect(after.entries[n - 1]).toMatchObject({
			amount: 20,
			status: "estimated",
		});
		expect(after.entries[n - 1]?.id).toBeUndefined();
	});

	test("extra charges and confirm-all", async () => {
		const id = await insurance();
		await client.plan.setPayment({
			expenseId: id,
			date: yearsAgo(1),
			amount: 500,
			note: "add-on",
		});
		const h = await client.plan.confirmPayments({ expenseId: id });
		expect(h.entries).toHaveLength(4);
		expect(h.estimated).toBe(0);
		expect(h.paid).toBe(4);
		expect(h.total).toBe(75500);
		expect(h.entries.filter((e) => !e.dueDate)).toHaveLength(1);
	});

	test("an unknown expense is NOT_FOUND", async () => {
		await expect(client.plan.payments({ expenseId: 999999 })).rejects.toThrow(
			/no recurring expense/,
		);
	});
});

describe("paid with one of the owner's cards", () => {
	const addCard = async (name: string) => {
		const [row] = await appDbFor("plan-u")
			.insert(cards)
			.values({ name })
			.returning();
		return row as NonNullable<typeof row>;
	};
	const stored = async (id: string) => {
		const [row] = await appDbFor("plan-u")
			.select()
			.from(recurringExpenses)
			.where(eq(recurringExpenses.id, Number(id)));
		return row;
	};

	test("its name links it, and the link follows a rename and other edits", async () => {
		const card = await addCard("Card A");
		const exp = await client.plan.addRecurring({
			name: "Phone",
			amount: 500,
			paidWith: " card a ",
		});
		expect(exp).toMatchObject({
			paidWith: "Card A",
			paidCardId: String(card.id),
		});
		expect(await stored(exp.id)).toMatchObject({
			paidWith: null,
			paidCardId: card.id,
		});

		await appDbFor("plan-u")
			.update(cards)
			.set({ name: "Card A Plus" })
			.where(eq(cards.id, card.id));
		const priced = await client.plan.updateRecurring({
			id: Number(exp.id),
			amount: 600,
		});
		expect(priced).toMatchObject({
			paidWith: "Card A Plus",
			paidCardId: String(card.id),
		});
		const { csv } = await client.export.recurringExpenses();
		expect(csv).toContain("Card A Plus");

		const cleared = await client.plan.updateRecurring({
			id: Number(exp.id),
			paidWith: null,
		});
		expect(cleared?.paidWith).toBeUndefined();
		expect(cleared?.paidCardId).toBeUndefined();
	});

	test("a card added after the expense counts at once, without touching the expense", async () => {
		const exp = await client.plan.addRecurring({
			name: "Broadband",
			amount: 800,
			paidWith: "Card Z",
		});
		expect(exp.paidCardId).toBeUndefined();
		const before = await stored(exp.id);

		const card = await addCard("Card Z");
		const listed = (await client.plan.recurring()).find((e) => e.id === exp.id);
		expect(listed?.paidCardId).toBe(String(card.id));
		expect(await stored(exp.id)).toEqual(before);
	});
});
