import { describe, expect, test } from "bun:test";
import type { TaxLine } from "./tax-files";
import {
	payerName,
	reportedPayers,
	samePayer,
	suggestHoldings,
} from "./tax-payers";

const line = (o: Partial<TaxLine>): TaxLine => ({
	source: "tds",
	category: "interest",
	label: null,
	payer: "ALPHA FINANCE LIMITED",
	payerId: "ABCD01234E",
	amount: 0,
	tds: 0,
	date: null,
	forFy: null,
	...o,
});

test("payerName drops punctuation, case and company words", () => {
	expect(payerName("Alpha & Beta Finance Pvt. Ltd.")).toBe(
		"ALPHA BETA FINANCE",
	);
	expect(payerName("THE DELTA BANK LIMITED")).toBe("DELTA BANK");
	// nothing but company words: better the words than nothing
	expect(payerName("THE LIMITED")).toBe("THE LIMITED");
});

test("samePayer: equal, or the whole shorter name begins the longer", () => {
	const same = (a: string, b: string) => samePayer(payerName(a), payerName(b));
	expect(
		same(
			"ALPHA CAPITAL SERVICES LTD",
			"Alpha Capital Services Limited M G Road Town",
		),
	).toBe(true);
	expect(
		same("Alpha Capital Services Limited M G Road", "ALPHA CAPITAL SERVICES"),
	).toBe(true);
	expect(same("ALPHA BIRCH FINANCE", "ALPHA BIRCH CAPITAL")).toBe(false);
	expect(same("ALPHA", "ALPHA HOUSING")).toBe(false);
	expect(same("ALPHA CAP", "ALPHA CAPITAL")).toBe(false);
});

describe("reportedPayers", () => {
	test("adds up one payer's lines, with its latest payment", () => {
		expect(
			reportedPayers([
				line({ amount: 100, tds: 10, date: "2026-06-30" }),
				line({ amount: 50, tds: 5, date: "2026-05-31" }),
			]),
		).toEqual([
			{
				payer: "ALPHA FINANCE LIMITED",
				names: ["ALPHA FINANCE"],
				tans: ["ABCD01234E"],
				income: [
					{
						category: "interest",
						label: null,
						amount: 150,
						tds: 15,
						twice: false,
					},
				],
				amount: 150,
				tds: 15,
				lastDate: "2026-06-30",
			},
		]);
	});

	test("income in both lists counts once, the larger of the two", () => {
		const [bank] = reportedPayers([
			line({
				category: "deposit",
				payer: "DELTA BANK",
				amount: 2000,
				tds: 200,
			}),
			line({
				source: "reported",
				category: "deposit",
				payer: "DELTA BANK LTD",
				payerId: null,
				amount: 30000,
			}),
			line({
				source: "reported",
				category: "deposit",
				payer: "DELTA BANK LTD",
				payerId: null,
				amount: 7000,
			}),
			line({
				source: "reported",
				category: "savings",
				payer: "DELTA BANK LTD",
				payerId: null,
				amount: 800,
			}),
		]);
		expect(bank?.income).toEqual([
			{
				category: "deposit",
				label: null,
				amount: 37000,
				tds: 200,
				twice: true,
			},
			{ category: "savings", label: null, amount: 800, tds: 0, twice: false },
		]);
		expect(bank?.amount).toBe(37800);
	});

	test("different kinds from one payer add up, twice or not", () => {
		const [p] = reportedPayers([
			line({ category: "deposit", amount: 600, tds: 60 }),
			line({ category: "interest", amount: 200, tds: 20 }),
		]);
		expect(p).toMatchObject({ amount: 800, tds: 80 });
	});

	test("one payer under two TANs or a longer name is one; a shared opening is not", () => {
		const payers = reportedPayers([
			line({
				payer: "ALPHA CAPITAL SERVICES M G ROAD",
				payerId: "WXYZ01234E",
				amount: 1,
			}),
			line({ payer: "ALPHA CAPITAL SERVICES LTD", amount: 2 }),
			line({ payer: "ALPHA CAPITAL TRUST", payerId: "PQRS01234E", amount: 5 }),
		]);
		expect(
			payers.map((p) => [p.payer, p.amount, p.tans.length, p.names.length]),
		).toEqual([
			["ALPHA CAPITAL TRUST", 5, 1, 1],
			["ALPHA CAPITAL SERVICES LTD", 3, 2, 2],
		]);
	});

	test("one TAN is one payer, whatever it calls itself", () => {
		expect(
			reportedPayers([
				line({ payer: "OLD NAME FINANCE", amount: 1 }),
				line({ payer: "NEW NAME CREDIT", amount: 2 }),
			]),
		).toHaveLength(1);
	});

	test("tax collected on a purchase is credit without income; tax paid and claims aren't payers", () => {
		expect(
			reportedPayers([
				line({ source: "tcs", category: "tcs", label: "Remittance", tds: 500 }),
				line({
					source: "paid",
					category: null,
					payer: "",
					payerId: null,
					amount: 9,
				}),
				line({
					source: "claimed",
					category: null,
					payer: "",
					amount: 9,
					tds: 9,
				}),
			]),
		).toMatchObject([{ amount: 0, tds: 500 }]);
	});
});

describe("suggestHoldings", () => {
	const holdings = [
		{ id: "1", name: "MoneyFoxx" },
		{ id: "2", name: "Kite (EarlyWage)" },
		{ id: "3", name: "Alpha Finserv" },
		{ id: "4", name: "Alpha Finserv" },
		{ id: "5", name: "Credit Vyse" },
		{ id: "6", name: "Seeds Pool" },
		{ id: "7", name: "Gem Bank FD" },
	];
	const ids = (payer: string) => suggestHoldings(payer, holdings);
	test("finds a distinctive word, joined, bracketed or shared by several", () => {
		expect(ids("MONEYFOXX FINANCE LIMITED")).toEqual(["1"]);
		expect(ids("MONEY FOXX FINANCE LIMITED")).toEqual(["1"]);
		expect(ids("EARLYWAGE SERVICES PRIVATE LIMITED")).toEqual(["2"]);
		expect(ids("ALPHA FINSERV LIMITED")).toEqual(["3", "4"]);
		expect(ids("CREDIT VYSE CAPITAL PRIVATE LIMITED")).toEqual(["5"]);
	});
	test("part of a joined word is not that word", () => {
		const card = [{ id: "8", name: "Rose Bank FD (Easy Money Card)" }];
		expect(suggestHoldings("MONEYFOXX FINANCE LIMITED", card)).toEqual([]);
		expect(suggestHoldings("EASY MONEY LIMITED", card)).toEqual(["8"]);
	});
	test("generic and very short words match nothing", () => {
		expect(ids("OMEGA CREDIT CAPITAL FINANCE BANK POOL TRUST")).toEqual([]);
		expect(ids("GEM BANK LIMITED")).toEqual([]);
	});
});
