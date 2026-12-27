import { type Bank, formatDate } from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Input } from "@money/ui/components/input";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Pencil } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { FIELD, Monogram, numeric } from "@/components/plan/item-sheet";
import { type CardView, groupByBank, shortDate } from "@/lib/cards";
import { useMoney } from "@/lib/currency";
import { orpc } from "@/utils/orpc";
import { CARD_ROW, Facts, Section, Tag } from "./parts";

/** Every open card under its bank, with the limit the bank's cards share counted once. */
export function BankList({
	banks,
	cards,
	limits,
	onOpen,
}: {
	banks: Bank[];
	cards: CardView[];
	limits: { total: number; known: number; of: number };
	onOpen: (id: string) => void;
}) {
	const { fmt } = useMoney();
	const groups = groupByBank({ banks, cards });
	if (groups.length === 0) return null;
	return (
		<Section
			title="By bank"
			aside={
				limits.known === 0
					? "No limits noted yet"
					: limits.known === limits.of
						? `${fmt(limits.total)} in limits`
						: `${fmt(limits.total)} across ${limits.known} of ${limits.of} limits`
			}
		>
			<div className="flex flex-col gap-5">
				{groups.map(({ bank, cards: held }) => (
					<div key={bank?.id ?? "none"} className="flex flex-col">
						{bank ? (
							<BankHeading bank={bank} />
						) : (
							<h3 className="border-border border-b py-1.5 text-muted-foreground text-sm">
								{banks.length > 0 ? "No bank noted" : "Banks not noted yet"}
							</h3>
						)}
						<ul>
							{held.map((c) => (
								<CardRow key={c.id} card={c} onOpen={onOpen} />
							))}
						</ul>
					</div>
				))}
			</div>
		</Section>
	);
}

function BankHeading({ bank }: { bank: Bank }) {
	const { fmt } = useMoney();
	const qc = useQueryClient();
	const id = useId();
	const [editing, setEditing] = useState(false);
	const [name, setName] = useState("");
	const [limit, setLimit] = useState("");
	const update = useMutation({
		...orpc.banks.update.mutationOptions(),
		onSuccess: () => {
			qc.invalidateQueries();
			setEditing(false);
		},
		onError: (e) => toast.error(`Not saved: ${e.message}`),
	});

	if (editing)
		return (
			<form
				className="flex flex-wrap items-end gap-2 border-border border-b py-2"
				onSubmit={(e) => {
					e.preventDefault();
					update.mutate({
						id: Number(bank.id),
						name,
						creditLimit: limit === "" ? null : Number(limit),
					});
				}}
			>
				<label
					htmlFor={`${id}-name`}
					className="flex min-w-32 flex-1 flex-col gap-1 text-muted-foreground text-xs"
				>
					Bank
					<Input
						id={`${id}-name`}
						value={name}
						onChange={(e) => setName(e.target.value)}
						maxLength={60}
						className={FIELD}
					/>
				</label>
				<label
					htmlFor={`${id}-limit`}
					className="flex min-w-32 flex-1 flex-col gap-1 text-muted-foreground text-xs"
				>
					Limit its cards share, ₹
					<Input
						id={`${id}-limit`}
						value={limit}
						onChange={(e) => setLimit(numeric(e.target.value))}
						inputMode="decimal"
						placeholder="Not known"
						autoFocus
						className={`${FIELD} tnum`}
					/>
				</label>
				<div className="flex gap-2 max-md:w-full">
					<Button
						type="button"
						variant="ghost"
						onClick={() => setEditing(false)}
						className="h-11 rounded-xl max-md:flex-1 md:h-9"
					>
						Cancel
					</Button>
					<Button
						type="submit"
						disabled={!name.trim() || !(Number(limit) >= 0) || update.isPending}
						className="h-11 rounded-xl max-md:flex-1 md:h-9"
					>
						Save
					</Button>
				</div>
			</form>
		);
	return (
		<div className="flex min-h-10 items-center justify-between gap-3 border-border border-b">
			<h3 className="min-w-0 truncate font-medium text-sm">{bank.name}</h3>
			<button
				type="button"
				onClick={() => {
					setName(bank.name);
					setLimit(bank.creditLimit?.toString() ?? "");
					setEditing(true);
				}}
				aria-label={`Edit ${bank.name}`}
				className="tnum flex min-h-10 shrink-0 cursor-pointer items-center gap-2 text-muted-foreground text-sm hover:text-foreground"
			>
				{bank.creditLimit === undefined
					? "Add its limit"
					: `${fmt(bank.creditLimit)} limit`}
				<Pencil className="size-3.5" />
			</button>
		</div>
	);
}

const VERDICT = { keep: "Keep", unsure: "Unsure", close: "Close" } as const;

function CardRow({
	card,
	onOpen,
}: {
	card: CardView;
	onOpen: (id: string) => void;
}) {
	const { fmt } = useMoney();
	const { dates, fee, paysFor } = card;
	const facts = [
		dates.nextBill ? `bill ${shortDate(dates.nextBill)}` : null,
		dates.nextDue ? `due ${shortDate(dates.nextDue)}` : null,
		!dates.nextBill && !dates.nextDue ? "bill dates not noted" : null,
		fee.renewsOn ? `renews ${shortDate(fee.renewsOn)}` : null,
		card.ownLimit !== undefined ? `own limit ${fmt(card.ownLimit)}` : null,
		paysFor.length > 0
			? `pays for ${paysFor.length} thing${paysFor.length === 1 ? "" : "s"} in Plan`
			: null,
	];
	return (
		<li className="border-border border-b last:border-b-0">
			<button
				type="button"
				onClick={() => onOpen(card.id)}
				className={CARD_ROW}
			>
				<Monogram name={card.name} size="sm" />
				<span className="min-w-0 flex-1">
					<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
						<span className="text-sm">
							<span className="font-medium">{card.name}</span>
							{card.last4 && (
								<span className="tnum text-muted-foreground">
									{" "}
									··{card.last4}
								</span>
							)}
						</span>
						{card.verdict && (
							<Tag
								tone={
									card.verdict === "keep"
										? "good"
										: card.verdict === "close"
											? "warn"
											: undefined
								}
							>
								{VERDICT[card.verdict]}
							</Tag>
						)}
						{card.usage === "unused" && !card.inUse && <Tag>Unused</Tag>}
					</span>
					<span className="block text-muted-foreground text-xs leading-relaxed">
						<Facts items={facts} />
					</span>
				</span>
				<span className="tnum shrink-0 text-right text-sm">
					{fee.amount === null ? (
						<span className="text-muted-foreground text-xs">fee not noted</span>
					) : fee.amount === 0 ? (
						"Free"
					) : (
						<>
							{fmt(fee.amount)}
							<span className="text-muted-foreground text-xs">/yr</span>
						</>
					)}
				</span>
			</button>
		</li>
	);
}

/** Cards no longer held, kept for the record. One whose fee still runs in Plan says so. */
export function ClosedCards({
	cards,
	onOpen,
}: {
	cards: CardView[];
	onOpen: (id: string) => void;
}) {
	const qc = useQueryClient();
	const closed = cards
		.filter((c) => c.closedOn)
		.sort((a, b) => (b.closedOn ?? "").localeCompare(a.closedOn ?? ""));
	// A fee left running costs money, so it isn't left folded away.
	const [open, setOpen] = useState(closed.some((c) => c.feeStillRunning));
	const end = useMutation({
		...orpc.plan.updateRecurring.mutationOptions(),
		onSuccess: () => qc.invalidateQueries(),
		onError: (e) => toast.error(`Not saved: ${e.message}`),
	});
	if (closed.length === 0) return null;
	return (
		<section className="flex flex-col">
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				className="flex min-h-11 cursor-pointer items-center gap-2 self-start text-muted-foreground text-sm hover:text-foreground"
			>
				<ChevronRight
					className={`size-4 transition-transform ${open ? "rotate-90" : ""}`}
				/>
				Closed ({closed.length})
			</button>
			{open && (
				<ul>
					{closed.map((c) => (
						<li key={c.id} className="border-border border-b last:border-b-0">
							<button
								type="button"
								onClick={() => onOpen(c.id)}
								className={`${CARD_ROW} items-center`}
							>
								<Monogram name={c.name} size="sm" className="opacity-60" />
								<span className="min-w-0 flex-1 truncate text-sm">
									{c.name}
								</span>
								<span className="shrink-0 text-muted-foreground text-xs">
									closed {formatDate(c.closedOn)}
								</span>
							</button>
							{c.feeStillRunning && c.feeExpenseId && c.closedOn && (
								<p className="flex flex-wrap items-center gap-x-2 pb-2 pl-11 text-sm">
									Its fee still runs in Plan.
									<Button
										type="button"
										variant="outline"
										size="sm"
										className="max-md:min-h-11"
										disabled={end.isPending}
										onClick={() =>
											end.mutate({
												id: Number(c.feeExpenseId),
												endDate: c.closedOn,
											})
										}
									>
										End it
									</Button>
								</p>
							)}
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
