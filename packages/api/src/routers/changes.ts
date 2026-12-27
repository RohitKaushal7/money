import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { listChanges, undoChange, withEntityLock } from "../change-log";
import { protectedProcedure } from "../index";

/** The change log of writes to this user's data, and undo for holdings, recurring expenses, cards and banks. */
export const changesRouter = {
	list: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					'List recent changes to the owner\'s data, newest first — writes made in the app (source "app") and by Claude (source "mcp"), with the procedure called, its input, its `batchId` (shared by every change one update_holdings apply made), and for holdings, recurring expenses, credit cards and banks the row before and after. Input: `limit` — how many changes to return (whole number, 1–200, default 50). Use a change\'s `id` with the undo tool.',
			},
		})
		.input(
			z
				.object({ limit: z.number().int().min(1).max(200).optional() })
				.optional(),
		)
		.handler(({ context, input }) =>
			listChanges(context.appDb, { limit: input?.limit ?? 50 }),
		),
	undo: protectedProcedure
		.meta({
			mcp: {
				kind: "write",
				description:
					"Undo one earlier change to a holding (investment), recurring expense, credit card or bank: an add is removed, an edit is reverted to the previous values, a delete is restored with the same id. Input: `id` (whole number, the change's id from the change list). Returns `{ ok: true }` once undone. Refused with a CONFLICT error giving the reason (and nothing changed) if that row has been edited since, if the change was already undone, if a deleted one's name is in use again, or if the change was not to one of these.",
			},
		})
		.input(z.object({ id: z.number().int().positive() }))
		.handler(async ({ context, input }) => {
			// Undo writes a row that logged writes also touch, so it takes turns with logged writes to them.
			const r = await withEntityLock(context.uid, () =>
				undoChange(context.appDb, input.id),
			);
			// An error, not `{ ok: false }`: the change log records only writes that succeeded.
			if (!r.ok) throw new ORPCError("CONFLICT", { message: r.reason });
			return r;
		}),
};
