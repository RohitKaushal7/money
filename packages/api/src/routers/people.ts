import { type AppDb, investments, people, settings, taxFiles } from "@money/db";
import {
	maskPan,
	normalizePan,
	PERSON_RELATIONS,
	type Person,
} from "@money/shared";
import { ORPCError } from "@orpc/server";
import { asc, count, eq } from "drizzle-orm";
import { z } from "zod";
import { protectedProcedure } from "../index";
import { OWNER_PAN_KEY } from "../owner-pan";
import { uniqueFailure } from "../unique";

/**
 * People whose name a holding can be in (ADR-0019): labels for tax planning, not users of the app. The full PAN
 * goes in and never comes out: every read, and the change log, carries it masked.
 */

type PersonRow = typeof people.$inferSelect;

function toPerson(r: PersonRow): Person {
	return {
		id: String(r.id),
		name: r.name,
		relation: r.relation as Person["relation"],
		panMasked: r.pan ? maskPan(r.pan) : undefined,
		birthYear: r.birthYear ?? undefined,
	};
}

export async function listPeople(appDb: AppDb): Promise<Person[]> {
	const rows = await appDb.select().from(people).orderBy(asc(people.id));
	return rows.map(toPerson);
}

/** Any case, spaces allowed; "" or null clears it. */
const panField = z
	.string()
	.nullable()
	.transform((raw, ctx) => {
		if (raw === null || raw.trim() === "") return null;
		const pan = normalizePan(raw);
		if (pan === null) {
			ctx.addIssue({
				code: "custom",
				message: "a PAN is 5 letters, 4 digits and a letter",
			});
			return z.NEVER;
		}
		return pan;
	})
	.optional();

const personInput = z.object({
	name: z.string().trim().min(1).max(80),
	relation: z.enum(PERSON_RELATIONS),
	pan: panField,
	birthYear: z
		.number()
		.int()
		.min(1900)
		.refine((y) => y <= new Date().getFullYear(), "that year hasn't come yet")
		.nullable()
		.optional(),
});

const idInput = z.object({ id: z.coerce.number().int().positive() });

const PERSON_FIELDS =
	"Fields: `name`; `relation` to the owner (parent | grandparent | sibling | adult_child | spouse | minor_child | sons_wife | other; income from money the owner gave a spouse or son's wife, and a minor child's income, is taxed as the owner's); `pan` (optional, 10 characters; stored in full but only ever returned masked; empty or null clears it); `birthYear` (optional; from 60 the TDS declaration rules are easier; null clears it).";

/** Refuse a name or PAN someone else already has, without repeating the PAN. */
async function refuseClash(
	appDb: AppDb,
	input: { name?: string; pan?: string | null },
	selfId?: number,
): Promise<void> {
	const others = (await appDb.select().from(people)).filter(
		(p) => p.id !== selfId,
	);
	const name = input.name?.toLowerCase();
	if (name && others.some((p) => p.name.toLowerCase() === name)) {
		throw new ORPCError("CONFLICT", {
			message: `You already have someone called ${input.name}.`,
		});
	}
	if (input.pan) {
		const [mine] = await appDb
			.select()
			.from(settings)
			.where(eq(settings.key, OWNER_PAN_KEY));
		if (mine?.value === input.pan)
			throw new ORPCError("CONFLICT", { message: "That PAN is yours." });
	}
	const samePan = input.pan && others.find((p) => p.pan === input.pan);
	if (samePan) {
		throw new ORPCError("CONFLICT", {
			message: `That PAN is already ${samePan.name}'s.`,
		});
	}
}

/** Two saves at once can both pass {@link refuseClash}; the table's own unique indexes then stop the second. */
async function savingPerson<T>(write: () => Promise<T>): Promise<T> {
	try {
		return await write();
	} catch (e) {
		const taken = /^people\.(name|pan)/.exec(uniqueFailure(e) ?? "")?.[1];
		if (taken)
			throw new ORPCError("CONFLICT", {
				message: `Someone with that ${taken === "pan" ? "PAN" : "name"} was just added.`,
			});
		throw e;
	}
}

export const peopleRouter = {
	list: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"List the people, other than the owner, whose name holdings can be in. They are labels for tax planning, not users of the app. Takes no input. Each has `id` (a holding's `ownerId` points to it), `name`, `relation` to the owner, `panMasked` (first three characters hidden) and `birthYear`; absent fields are omitted.",
			},
		})
		.handler(({ context }) => listPeople(context.appDb)),

	add: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				redact: ["pan"],
				description: `Add a person whose name holdings can be in, for tax planning. Returns the person with their id. ${PERSON_FIELDS} Required: name, relation. Logged but not undoable; use the remove tool instead.`,
			},
		})
		.input(personInput)
		.handler(async ({ context, input }) => {
			await refuseClash(context.appDb, input);
			const [row] = await savingPerson(() =>
				context.appDb.insert(people).values(input).returning(),
			);
			if (!row) throw new Error("insert failed");
			return toPerson(row);
		}),

	update: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				redact: ["pan"],
				description: `Edit one person; only the fields given change. Input: \`id\` (whole number) plus any of the fields below. ${PERSON_FIELDS} Returns the person, or null if no one has that id. Logged but not undoable.`,
			},
		})
		.input(personInput.partial().merge(idInput))
		.handler(async ({ context, input }) => {
			const { id, ...rest } = input;
			await refuseClash(context.appDb, rest, id);
			const [row] = await savingPerson(() =>
				context.appDb
					.update(people)
					.set({ ...rest, updatedAt: new Date() })
					.where(eq(people.id, id))
					.returning(),
			);
			return row ? toPerson(row) : null;
		}),

	remove: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Remove one person. Input: `id` (whole number). Refused while any holding is in their name or any tax file is theirs: move or delete those first. Logged but not undoable.",
			},
		})
		.input(idInput)
		.handler(async ({ context, input }) => {
			const [held] = await context.appDb
				.select({ n: count() })
				.from(investments)
				.where(eq(investments.ownerId, input.id));
			const n = held?.n ?? 0;
			if (n > 0) {
				throw new ORPCError("CONFLICT", {
					message: `${n} holding${n === 1 ? " is" : "s are"} in their name. Move or delete ${n === 1 ? "it" : "them"} first.`,
				});
			}
			const [files] = await context.appDb
				.select({ n: count() })
				.from(taxFiles)
				.where(eq(taxFiles.personId, input.id));
			if (files && files.n > 0)
				throw new ORPCError("CONFLICT", {
					message: `${files.n} tax file${files.n === 1 ? " is" : "s are"} theirs. Delete ${files.n === 1 ? "it" : "them"} on the Tax page first.`,
				});
			await context.appDb.delete(people).where(eq(people.id, input.id));
			return { ok: true };
		}),
};
