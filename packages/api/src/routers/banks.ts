import { banks, cards } from "@money/db";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { toBank } from "../cards-view";
import { protectedProcedure } from "../index";
import { uniqueFailure } from "../unique";

/** Banks hold the credit limit their cards share (ADR-0020). One is made by naming it on a card. */

const idInput = z.object({ id: z.coerce.number().int().positive() });

const nameTaken = (name: string | undefined) =>
	new ORPCError("CONFLICT", {
		message: `You already have a bank called ${name}.`,
	});

export const banksRouter = {
	update: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "banks",
				operation: "update",
				description:
					"Edit one of the banks the owner's credit cards are from; only the fields given change. Input: `id` (whole number, a bank's id from cards_list), `name`, `creditLimit` (INR, the one limit all its cards share; null = not known). A card with a limit of its own has it on the card, as `ownLimit`. To add a bank, name it on a card. Returns the bank, or null if none has that id. Undoable via the change log.",
			},
		})
		.input(
			idInput.extend({
				name: z.string().trim().min(1).max(60).optional(),
				creditLimit: z.number().nonnegative().nullable().optional(),
			}),
		)
		.handler(async ({ context, input }) => {
			const { id, ...rest } = input;
			const wanted = rest.name?.toLowerCase();
			const others = await context.appDb.select().from(banks);
			if (others.some((b) => b.id !== id && b.name.toLowerCase() === wanted))
				throw nameTaken(rest.name);
			try {
				const [row] = await context.appDb
					.update(banks)
					.set({ ...rest, updatedAt: new Date() })
					.where(eq(banks.id, id))
					.returning();
				return row ? toBank(row) : null;
			} catch (e) {
				throw uniqueFailure(e) ? nameTaken(rest.name) : e;
			}
		}),

	remove: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				entity: "banks",
				operation: "delete",
				description:
					"Remove a bank that has no cards. Input: `id` (whole number). Refused while any card, open or closed, is in it: give those another bank first. Undoable via the change log.",
			},
		})
		.input(idInput)
		.handler(async ({ context, input }) => {
			const held = await context.appDb
				.select({ name: cards.name })
				.from(cards)
				.where(eq(cards.bankId, input.id));
			if (held.length > 0)
				throw new ORPCError("CONFLICT", {
					message: `${held.map((c) => c.name).join(", ")} ${held.length === 1 ? "is" : "are"} from this bank. Give ${held.length === 1 ? "it" : "them"} another bank first.`,
				});
			await context.appDb.delete(banks).where(eq(banks.id, input.id));
			return { ok: true };
		}),
};
