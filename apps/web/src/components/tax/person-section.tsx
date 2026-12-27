import type { ForecastPerson, Person } from "@money/shared";
import { Button } from "@money/ui/components/button";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ArmedDelete } from "@/components/armed-delete";
import { PersonForm } from "@/components/plan/person-form";
import { useMoney } from "@/lib/currency";
import { clubbingNote, RELATION_LABEL } from "@/lib/people";
import { roomState } from "@/lib/tax-view";
import { orpc } from "@/utils/orpc";
import { Meter } from "./bars";
import { Block, Fold, HoldingRow } from "./parts";

const GIFTS =
	"https://www.incometaxindia.gov.in/documents/d/guest/faqs-on-gifts-received-by-an-individual-or-huf";
const CLUBBING =
	"https://www.incometaxindia.gov.in/documents/d/guest/faqs-on-clubbing-of-income";

/** One other person: how much of their tax-free room is used, and every holding in their name. */
export function PersonSection({
	p,
	person,
	onOpen,
	onAdd,
	onRemoved,
}: {
	p: ForecastPerson;
	/** absent for a holding whose person was removed */
	person: Person | undefined;
	onOpen: (id: string) => void;
	onAdd: () => void;
	onRemoved: () => void;
}) {
	const { fmt } = useMoney();
	const qc = useQueryClient();
	const [editing, setEditing] = useState(false);
	const remove = useMutation({
		...orpc.people.remove.mutationOptions(),
		onSuccess: () => {
			qc.invalidateQueries();
			onRemoved();
		},
		onError: (e: Error) => toast.error(e.message),
	});
	const room = roomState(p);
	const given = p.holdings.filter((h) => h.countsInPlan);
	const own = p.holdings.filter((h) => !h.countsInPlan);
	const about = [
		person && RELATION_LABEL[person.relation],
		person?.panMasked && `PAN ${person.panMasked}`,
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-col gap-3">
				<div className="flex items-start justify-between gap-3">
					<div className="flex min-w-0 flex-col">
						<h3 className="truncate font-display font-medium text-lg">
							{p.name}
						</h3>
						{about && (
							<span className="text-muted-foreground text-xs">{about}</span>
						)}
					</div>
					{person && !editing && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="shrink-0 max-md:min-h-11"
							onClick={() => setEditing(true)}
						>
							Edit
						</Button>
					)}
				</div>
				{person && editing && (
					<div className="flex max-w-md flex-col gap-2">
						<PersonForm
							initial={person}
							onSaved={() => setEditing(false)}
							onCancel={() => setEditing(false)}
						/>
						<ArmedDelete
							onConfirm={() => remove.mutate({ id: Number(person.id) })}
							label={`Remove ${person.name}`}
							title={`Remove ${person.name}`}
							size="sm"
							disabled={remove.isPending}
							className="self-start max-md:min-h-11"
						/>
					</div>
				)}
				{room && (
					<div className="flex flex-col gap-2">
						<div className="flex flex-wrap items-baseline justify-between gap-x-3">
							<span className="tnum whitespace-nowrap font-display font-medium text-2xl">
								{fmt(p.tax)}
								<span className="ml-1 font-normal font-sans text-muted-foreground text-sm">
									tax a year
								</span>
							</span>
							<span className="tnum whitespace-nowrap text-muted-foreground text-sm">
								{fmt(p.taxable)} of {fmt(room.limit)}
							</span>
						</div>
						<Meter
							used={p.taxable}
							limit={room.limit}
							tone={room.stage === "taxed" ? "uncovered" : "covered"}
						/>
						<p className="text-sm">
							{room.stage === "clear"
								? `Room for ${fmt(room.left)} more with no tax and no TDS.`
								: room.stage === "refund"
									? `Room for ${fmt(room.left)} more with no tax, but TDS is cut first.`
									: `Past ${fmt(room.limit)}, so tax is due.`}
						</p>
					</div>
				)}
			</div>

			<Block
				title="Their own money"
				hint="Not part of your net worth or coverage"
				action={
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="shrink-0 max-md:min-h-11"
						onClick={onAdd}
					>
						<Plus className="size-3.5" /> Add
					</Button>
				}
			>
				{own.length === 0 ? (
					<p className="py-2 text-muted-foreground text-sm">
						Add their FDs and bonds, so the room above is right.
					</p>
				) : (
					<ul className="flex flex-col">
						{own.map((h) => (
							<HoldingRow
								key={h.id}
								h={h}
								note={h.clubbed ? "taxed as yours" : undefined}
								onOpen={() => onOpen(h.id)}
							/>
						))}
					</ul>
				)}
			</Block>
			{given.length > 0 && (
				<Block title="You put in their name" hint="Counts in your plan">
					<ul className="flex flex-col">
						{given.map((h) => (
							<HoldingRow
								key={h.id}
								h={h}
								note={h.clubbed ? "taxed as yours" : undefined}
								onOpen={() => onOpen(h.id)}
							/>
						))}
					</ul>
				</Block>
			)}
			{room && (
				<Fold title="How this works">
					<li className="flex max-w-2xl flex-col gap-2 pb-2 text-muted-foreground text-sm">
						<p>
							{room.stage === "clear"
								? "Giving Form 121 to each bank and company that pays them stops the TDS."
								: room.stage === "refund"
									? "The TDS comes back when they file a return."
									: ""}{" "}
							{room.mustFile
								? "They have to file a return."
								: `Above ${fmt(p.room?.returnAbove ?? 0)} a year they'd have to file a return.`}
						</p>
						{person && <GiftNote person={person} />}
					</li>
				</Fold>
			)}
		</div>
	);
}

/** What the law makes of money given to this person, in a sentence or two. */
function GiftNote({ person }: { person: Person }) {
	const link = "underline underline-offset-4 hover:text-foreground";
	const clubbed =
		person.relation === "spouse" ||
		person.relation === "sons_wife" ||
		person.relation === "minor_child";
	return (
		<p>
			{clubbed
				? clubbingNote(person.relation)
				: person.relation === "other"
					? "If they aren't a close relative, gifts to them of more than ₹50,000 a year are taxed as their income."
					: "A gift to them is tax-free, and what it earns is taxed as theirs, as long as you give it outright. If they have to return it, or you control it, it's taxed as yours."}{" "}
			The tax department explains{" "}
			<a href={GIFTS} target="_blank" rel="noreferrer" className={link}>
				gifts
			</a>{" "}
			and{" "}
			<a href={CLUBBING} target="_blank" rel="noreferrer" className={link}>
				whose tax it is
			</a>
			.
		</p>
	);
}
