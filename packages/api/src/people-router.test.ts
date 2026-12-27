import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-people-router-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const { changeLog, investments } = await import("@money/db");
const { provisionUserApp } = await import("@money/db/migrate");
const { appRouter } = await import("./routers/index");
const { appDbFor, controlDb } = await import("./db");

const client = createRouterClient(appRouter, {
	context: {
		session: { user: { id: "people-u" } },
		controlDb: controlDb(),
		unlockToken: null,
		via: undefined,
		batchId: undefined,
	} as unknown as Context,
});
const db = () => appDbFor("people-u");

beforeAll(async () => {
	await provisionUserApp("people-u");
});

const PAN = "ABCPK1234L";

describe("people", () => {
	test("a PAN is stored but never returned or logged", async () => {
		const added = await client.people.add({
			name: "  Asha ",
			relation: "parent",
			pan: " abcpk1234l",
			birthYear: 1970,
		});
		expect(added).toMatchObject({
			name: "Asha",
			relation: "parent",
			panMasked: "XXXPK1234L",
			birthYear: 1970,
		});
		const everything = JSON.stringify([
			added,
			await client.people.list(),
			await client.changes.list(),
			await db().select().from(changeLog),
		]);
		expect(everything).toContain("XXXPK1234L");
		expect(everything.toUpperCase()).not.toContain(PAN);
	});

	test("the same PAN or name can't be added twice", async () => {
		const samePan = client.people.add({
			name: "Someone",
			relation: "other",
			pan: PAN,
		});
		await expect(samePan).rejects.toMatchObject({ code: "CONFLICT" });
		await samePan.catch((e: Error) => expect(e.message).not.toContain(PAN));
		await expect(
			client.people.add({ name: "asha", relation: "other" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	test("a malformed PAN and an impossible birth year are refused", async () => {
		await expect(
			client.people.add({ name: "Bad", relation: "other", pan: "ABC" }),
		).rejects.toThrow(/Input validation failed/);
		for (const birthYear of [1800, 2999]) {
			await expect(
				client.people.add({ name: "Bad", relation: "other", birthYear }),
			).rejects.toThrow(/Input validation failed/);
		}
	});

	test("an edit changes only what it names, and an empty PAN clears it", async () => {
		const p = await client.people.add({
			name: "Ravi",
			relation: "sibling",
			pan: "XYZPK9876M",
			birthYear: 1990,
		});
		const id = Number(p.id);
		// saving someone under their own name and PAN isn't a clash
		expect(
			await client.people.update({ id, name: "Ravi", pan: "XYZPK9876M" }),
		).toMatchObject({ name: "Ravi", panMasked: "XXXPK9876M" });
		const renamed = await client.people.update({ id, name: "Ravi K" });
		expect(renamed).toMatchObject({
			name: "Ravi K",
			relation: "sibling",
			panMasked: "XXXPK9876M",
			birthYear: 1990,
		});
		const cleared = await client.people.update({ id, pan: "" });
		expect(cleared?.panMasked).toBeUndefined();
		await expect(
			client.people.update({ id, name: "ASHA" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	test("someone with holdings in their name can't be removed", async () => {
		const p = await client.people.add({ name: "Meera", relation: "parent" });
		const id = Number(p.id);
		await db().insert(investments).values({
			name: "FD",
			type: "fd",
			incomeClass: "income",
			ownerId: id,
		});
		await expect(client.people.remove({ id })).rejects.toThrow(/1 holding/);
		await db().delete(investments);
		expect(await client.people.remove({ id })).toEqual({ ok: true });
		expect((await client.people.list()).map((x) => x.name)).not.toContain(
			"Meera",
		);
	});
});
