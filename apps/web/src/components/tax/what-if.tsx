import {
	type ForecastHolding,
	type ForecastPerson,
	formatDate,
} from "@money/shared";
import { Select } from "@money/ui/components/select";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useMoney } from "@/lib/currency";
import { clubbingNote } from "@/lib/people";
import { roomState } from "@/lib/tax-view";
import { orpc } from "@/utils/orpc";
import { Block } from "./parts";

/**
 * Tick holdings to see what someone else holding them would save. Soonest to mature first, as money coming free
 * is the easy kind to place in another name. Nothing here is saved.
 */
export function WhatIf({
	mine,
	people,
}: {
	/** the owner's own taxable holdings */
	mine: ForecastHolding[];
	people: ForecastPerson[];
}) {
	const { fmt } = useMoney();
	const [picked, setPicked] = useState<string[]>([]);
	const [chosen, setChosen] = useState<string | null>(null);
	const person = people.find((p) => p.id === chosen) ?? people[0];
	const rows = [...mine].sort((a, b) =>
		(a.maturityDate ?? "9999").localeCompare(b.maturityDate ?? "9999"),
	);
	// a holding moved or deleted meanwhile drops out of the sum
	const live = picked.filter((id) => rows.some((h) => h.id === id));

	const result = useQuery({
		...orpc.tax.forecast.queryOptions({
			input: {
				moves: live.map((id) => ({
					holdingId: Number(id),
					ownerId: Number(person?.id),
				})),
			},
		}),
		enabled: live.length > 0 && person?.id != null,
		placeholderData: keepPreviousData,
	});
	if (!person || rows.length === 0) return null;

	const clubbed =
		person.relation === "spouse" ||
		person.relation === "sons_wife" ||
		person.relation === "minor_child";
	const after = result.data?.people.find((p) => p.id === person.id);
	const room = after ? roomState(after) : null;
	const saving = result.data?.saving ?? 0;

	return (
		<Block
			title="What if someone else held it?"
			hint="Tick holdings to see the saving. Nothing is changed."
			action={
				people.length > 1 && (
					<Select
						value={person.id ?? ""}
						onValueChange={setChosen}
						options={people.map((p) => ({
							value: p.id ?? "",
							label: p.name ?? "",
						}))}
						aria-label="Who would hold it"
						className="w-auto max-w-40"
					/>
				)
			}
		>
			{clubbed ? (
				<p className="py-2 text-muted-foreground text-sm">
					{person.name} holding it would save nothing.{" "}
					{clubbingNote(person.relation)}
				</p>
			) : (
				<>
					<ul className="flex flex-col">
						{rows.map((h) => (
							<li key={h.id} className="border-border border-b last:border-b-0">
								<label className="flex min-h-12 cursor-pointer items-center gap-3 py-1.5 transition-colors hover:bg-secondary/20">
									<input
										type="checkbox"
										checked={live.includes(h.id)}
										onChange={(e) =>
											setPicked(
												e.target.checked
													? [...live, h.id]
													: live.filter((id) => id !== h.id),
											)
										}
										className="size-4 shrink-0 accent-foreground max-md:size-5"
									/>
									<span className="min-w-0 flex-1 truncate text-sm">
										{h.name}
									</span>
									<span className="tnum shrink-0 text-muted-foreground text-xs">
										{h.maturityDate
											? `matures ${formatDate(h.maturityDate)}`
											: "no maturity date"}
									</span>
								</label>
							</li>
						))}
					</ul>
					<output
						aria-live="polite"
						className="mt-2 block rounded-xl bg-secondary/60 px-4 py-3 text-sm"
					>
						{live.length === 0 || !after || !room ? (
							<span className="text-muted-foreground">
								{person.name} can earn {fmt(person.room?.noTax.left ?? 0)} more
								a year before owing any tax.
							</span>
						) : (
							<>
								<span className="block font-medium text-base">
									{saving >= 1
										? `Saves ${fmt(saving)} a year`
										: saving <= -1
											? `Costs ${fmt(-saving)} more a year`
											: "Saves nothing"}
								</span>
								<span className="block text-muted-foreground">
									{person.name} would earn {fmt(after.taxable)} a year
									{room.stage === "clear"
										? `, with room for ${fmt(room.left)} more before TDS is cut.`
										: room.stage === "refund"
											? ". No tax on it, but TDS is cut and comes back through a return."
											: `, and pay ${fmt(after.tax)} in tax.`}
								</span>
							</>
						)}
					</output>
				</>
			)}
		</Block>
	);
}
