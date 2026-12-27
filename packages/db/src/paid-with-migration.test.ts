import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { migrateUpTo } from "./testing/migrate-to";

const dir = mkdtempSync(join(tmpdir(), "money-paid-with-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("0012/0013 turn v1.3.0's method + card into paid_with text and drop the old columns", async () => {
	const url = `file:${join(dir, "app.db")}`;
	await migrateUpTo("app", url, "0012_paid_with", dir);
	const client = createClient({ url });
	await client.execute(
		"INSERT INTO cards (id, name) VALUES (7, 'HDFC Swiggy')",
	);
	await client.execute(`INSERT INTO recurring_expenses (id, name, amount, payment_method, card_id) VALUES
		(1, 'a', 1, 'card', 7), (2, 'b', 1, 'upi_autopay', NULL), (3, 'c', 1, NULL, NULL), (4, 'd', 1, 'card', NULL)`);

	// Only as far as these two: 0019 turns the text into a link to the card.
	await migrateUpTo("app", url, "0014_daily_arachne", dir);

	const rows = await client.execute(
		"SELECT paid_with FROM recurring_expenses ORDER BY id",
	);
	expect(rows.rows.map((r) => r.paid_with)).toEqual([
		"HDFC Swiggy",
		"UPI AutoPay",
		null,
		"Credit card",
	]);
	const cols = await client.execute("PRAGMA table_info(recurring_expenses)");
	const names = cols.rows.map((c) => c.name);
	expect(names).toContain("paid_with");
	expect(names).not.toContain("payment_method");
	expect(names).not.toContain("card_id");
	client.close();
});
