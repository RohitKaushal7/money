import type { PaymentEntry, PaymentHistory } from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Input } from "@money/ui/components/input";
import { Select } from "@money/ui/components/select";
import { cn } from "@money/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { DateInput } from "@/components/date-input";
import { MoneyNative, useMoney } from "@/lib/currency";
import { haptics } from "@/lib/haptics";
import { orpc } from "@/utils/orpc";
import { FIELD, numeric, tint, todayISO } from "./item-sheet";

/**
 * What a recurring expense has actually taken, payment by payment, and the total of it.
 *
 * Every scheduled payment so far is listed. One the owner hasn't written down is an *estimate* at today's
 * price, shown faded with "≈", so the total says how much of it is known and how much is guessed. Tapping a
 * payment opens its editor in place, like the sheet's own rows; a payment is saved on its own button, not
 * the sheet's Save, because it is a record of the past rather than part of the expense's settings.
 */

/** Bars beyond this are summarised by the count, not drawn: a 2019 monthly bill would be 80 slivers. */
const MAX_BARS = 24;
/** Payments listed before "Show all". */
const FIRST_ROWS = 6;

/** "15 Dec 2025" */
function dayMonthYear(iso: string): string {
	const [y, m, d] = iso.split("-").map(Number);
	if (!y || !m || !d) return iso;
	return new Intl.DateTimeFormat("en-IN", {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(new Date(Date.UTC(y, m - 1, d)));
}

/** "Dec 2024" */
function monthYear(iso: string): string {
	const [y, m] = iso.split("-").map(Number);
	if (!y || !m) return iso;
	return new Intl.DateTimeFormat("en-IN", {
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(new Date(Date.UTC(y, m - 1, 1)));
}

/** A stable key for an entry, stored or not. */
const keyOf = (e: PaymentEntry) => e.id ?? `due:${e.dueDate}`;

export function PaymentHistorySection({
	expenseId,
	accent,
	upcoming,
}: {
	expenseId: number;
	accent: string;
	/** draw the next payment as a dashed bar */
	upcoming: boolean;
}) {
	const qc = useQueryClient();
	const queryOptions = orpc.plan.payments.queryOptions({
		input: { expenseId },
	});
	const q = useQuery(queryOptions);
	const [openKey, setOpenKey] = useState<string | null>(null);
	const [showAll, setShowAll] = useState(false);

	const onSaved = (h: PaymentHistory) => {
		qc.setQueryData(queryOptions.queryKey, h);
		setOpenKey(null);
		haptics.selected();
	};
	const set = useMutation({
		...orpc.plan.setPayment.mutationOptions(),
		onSuccess: onSaved,
	});
	const remove = useMutation({
		...orpc.plan.removePayment.mutationOptions(),
		onSuccess: onSaved,
	});
	const confirmAll = useMutation({
		...orpc.plan.confirmPayments.mutationOptions(),
		onSuccess: onSaved,
	});
	const busy = set.isPending || remove.isPending || confirmAll.isPending;

	const h = q.data;
	if (!h) return null;
	const entries = h.entries;
	const counted = entries.length - h.skipped;
	const newEditor = (
		<PaymentEditor
			accent={accent}
			currency={h.currency}
			busy={busy}
			onCancel={() => setOpenKey(null)}
			onSave={(v) => set.mutate({ expenseId, ...v, dueDate: "" })}
		/>
	);
	// No schedule yet (no first-payment date): payments can still be written down one by one.
	if (entries.length === 0) {
		return openKey === "new" ? (
			<div className="rounded-2xl bg-secondary/60 pt-2.5">{newEditor}</div>
		) : (
			<AddPayment
				onClick={() => setOpenKey("new")}
				label="Add a payment you made"
			/>
		);
	}

	const newestFirst = [...entries].reverse();
	const listed = showAll ? newestFirst : newestFirst.slice(0, FIRST_ROWS);
	const first = entries[0];
	const max = Math.max(1, ...entries.map((e) => e.amount));
	const bars = entries.slice(-MAX_BARS);
	const allKnown = h.estimated === 0;

	return (
		<section className="flex flex-col gap-1.5">
			<h3 className="px-3 text-muted-foreground text-xs">Payments</h3>
			<div className="flex flex-col gap-2.5 rounded-2xl bg-secondary/60 px-4 py-3.5">
				<div className="flex items-start justify-between gap-3">
					<div className="min-w-0">
						<p className="text-muted-foreground text-xs">
							{counted} {counted === 1 ? "payment" : "payments"}
							{first ? ` since ${monthYear(first.date)}` : ""}
						</p>
						<p className="tnum font-display font-medium text-xl">
							{allKnown && !h.converted ? "" : "≈ "}
							<MoneyNative amount={h.total} code={h.currency} />
						</p>
					</div>
					{h.estimated > 0 && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={busy}
							onClick={() => confirmAll.mutate({ expenseId })}
							className="-mr-2 shrink-0"
							style={{ color: accent }}
						>
							Mark all paid
						</Button>
					)}
				</div>
				<div className="flex h-10 items-end gap-[3px]" aria-hidden="true">
					{entries.length > MAX_BARS && (
						<span className="self-center pr-1 text-muted-foreground text-xs">
							+{entries.length - MAX_BARS}
						</span>
					)}
					{bars.map((e) => (
						<span
							key={keyOf(e)}
							className={cn(
								"max-w-4 flex-1 rounded-t-[3px]",
								e.status === "estimated" && "border-[1.5px] border-dashed",
							)}
							style={{
								height:
									e.status === "skipped"
										? "2px"
										: `${Math.max(8, (e.amount / max) * 100)}%`,
								background:
									e.status === "paid"
										? tint(accent, 70)
										: e.status === "estimated"
											? tint(accent, 20)
											: tint("var(--muted-foreground)", 40),
								borderColor:
									e.status === "estimated" ? tint(accent, 60) : undefined,
							}}
						/>
					))}
					{upcoming && (
						<span
							className="h-full max-w-4 flex-1 rounded-t-[3px] border-[1.5px] border-dotted opacity-50"
							style={{ borderColor: accent }}
						/>
					)}
				</div>
				<p className="text-muted-foreground text-xs">
					{h.estimated === 0
						? h.converted
							? "Every payment written down. Ones in another currency are converted at today's rate."
							: "Every payment written down."
						: h.paid === 0
							? "All estimated. Tap a payment to put in what you actually paid."
							: `${h.paid} of ${counted} written down; tap an estimate to fix it.`}
				</p>
			</div>

			<div className="flex flex-col divide-y divide-border overflow-hidden rounded-2xl bg-secondary/60">
				{openKey === "new" && <div className="pt-2.5">{newEditor}</div>}
				{listed.map((e) => {
					const k = keyOf(e);
					const open = openKey === k;
					const later =
						e.dueDate != null &&
						entries.some(
							(x) =>
								x.dueDate != null &&
								x.dueDate > (e.dueDate as string) &&
								x.status !== "skipped",
						);
					return (
						<div key={k}>
							<PaymentRow
								entry={e}
								open={open}
								accent={accent}
								onToggle={() => setOpenKey(open ? null : k)}
							/>
							{open && (
								<PaymentEditor
									entry={e}
									accent={accent}
									currency={h.currency}
									busy={busy}
									canApplyLater={later}
									onCancel={() => setOpenKey(null)}
									onSave={(v) =>
										set.mutate({
											expenseId,
											id: e.id ? Number(e.id) : undefined,
											dueDate: e.dueDate ?? "",
											...v,
										})
									}
									onSkip={
										e.dueDate && e.status !== "skipped"
											? (v) =>
													set.mutate({
														expenseId,
														id: e.id ? Number(e.id) : undefined,
														dueDate: e.dueDate,
														...v,
														amount: 0,
														status: "skipped",
														applyToLater: false,
													})
											: undefined
									}
									onRemove={
										e.id
											? () => remove.mutate({ expenseId, id: Number(e.id) })
											: undefined
									}
									removeLabel={e.dueDate ? "Back to estimate" : "Delete"}
								/>
							)}
						</div>
					);
				})}
				{newestFirst.length > FIRST_ROWS && (
					<button
						type="button"
						onClick={() => setShowAll((v) => !v)}
						className="min-h-11 cursor-pointer px-3.5 text-left text-muted-foreground text-sm transition-colors hover:bg-secondary"
					>
						{showAll ? "Show fewer" : `Show all ${newestFirst.length}`}
					</button>
				)}
				{openKey !== "new" && (
					<button
						type="button"
						onClick={() => setOpenKey("new")}
						className="flex min-h-11 cursor-pointer items-center gap-2 px-3.5 text-left text-muted-foreground text-sm transition-colors hover:bg-secondary"
					>
						<Plus className="size-4" />
						Add an extra charge
					</button>
				)}
			</div>
		</section>
	);
}

function AddPayment({
	onClick,
	label,
}: {
	onClick: () => void;
	label: string;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-border border-dashed px-4 py-3 text-left text-muted-foreground text-sm transition-colors hover:bg-secondary/40"
		>
			<Plus className="size-4 shrink-0" />
			{label}
		</button>
	);
}

function PaymentRow({
	entry: e,
	open,
	accent,
	onToggle,
}: {
	entry: PaymentEntry;
	open: boolean;
	accent: string;
	onToggle: () => void;
}) {
	const sub =
		e.status === "skipped"
			? "Skipped"
			: e.status === "estimated"
				? e.id
					? "Estimated, at the price of the time"
					: "Estimated"
				: !e.dueDate
					? "Extra charge"
					: null;
	const line = [sub, e.note].filter(Boolean).join(" · ");
	return (
		<button
			type="button"
			onClick={onToggle}
			aria-expanded={open}
			className="flex min-h-13 w-full cursor-pointer items-center gap-3 px-3.5 py-2 text-left text-[0.9375rem] transition-colors hover:bg-secondary active:bg-secondary md:min-h-11 md:text-sm"
		>
			<span className="min-w-0 flex-1">
				<span className="block">{dayMonthYear(e.date)}</span>
				{line && (
					<span className="block truncate text-muted-foreground text-xs">
						{line}
					</span>
				)}
			</span>
			<span
				className={cn(
					"tnum shrink-0 text-right",
					e.status === "paid" && "text-foreground",
					e.status === "estimated" && "text-muted-foreground",
					e.status === "skipped" && "text-muted-foreground/60 line-through",
				)}
				style={open ? { color: accent } : undefined}
			>
				{e.status === "estimated" && "≈ "}
				<MoneyNative amount={e.amount} code={e.currency} />
			</span>
			<ChevronRight
				className={cn(
					"size-4 shrink-0 text-muted-foreground/60 transition-transform duration-200",
					open && "rotate-90",
				)}
			/>
		</button>
	);
}

interface PaymentValues {
	date: string;
	amount: number;
	currency: string;
	note: string | null;
	applyToLater?: boolean;
}

function PaymentEditor({
	entry,
	accent,
	currency: homeCurrency,
	busy,
	canApplyLater,
	onSave,
	onSkip,
	onRemove,
	removeLabel,
	onCancel,
}: {
	/** absent = a new extra charge */
	entry?: PaymentEntry;
	accent: string;
	currency: string;
	busy: boolean;
	canApplyLater?: boolean;
	onSave: (v: PaymentValues) => void;
	onSkip?: (v: PaymentValues) => void;
	onRemove?: () => void;
	removeLabel?: string;
	onCancel: () => void;
}) {
	const { enabled } = useMoney();
	const [date, setDate] = useState<string | null>(entry?.date ?? todayISO());
	const [amount, setAmount] = useState(
		entry && entry.status !== "skipped" ? String(entry.amount) : "",
	);
	const [currency, setCurrency] = useState(entry?.currency ?? homeCurrency);
	const [note, setNote] = useState(entry?.note ?? "");
	const [applyLater, setApplyLater] = useState(false);

	const n = Number(amount);
	const amountOk = amount !== "" && Number.isFinite(n) && n >= 0;
	const dateOk = !!date;
	const values = (): PaymentValues => ({
		date: date as string,
		amount: n,
		currency,
		note: note.trim() || null,
		applyToLater: applyLater,
	});
	const multiCurrency = enabled.length > 1 || currency !== homeCurrency;

	return (
		<div className="fade-in-0 slide-in-from-top-1 flex animate-in flex-col gap-3 px-3.5 pt-1 pb-3.5 duration-200">
			<div className="flex gap-2">
				<Input
					type="text"
					inputMode="decimal"
					value={amount}
					onChange={(e) => setAmount(numeric(e.target.value))}
					placeholder="What you paid"
					aria-label="Amount paid"
					autoFocus
					enterKeyHint="done"
					className={`${FIELD} tnum flex-1 text-lg md:text-base`}
				/>
				{multiCurrency && (
					<Select
						value={currency}
						onValueChange={setCurrency}
						options={(enabled.some((c) => c.code === currency)
							? enabled
							: [...enabled, { code: currency, symbol: currency }]
						).map((c) => ({
							value: c.code,
							label: `${c.symbol} ${c.code}`,
						}))}
						sheetTitle="Currency"
						aria-label="Currency"
						className={`${FIELD} w-28 shrink-0`}
					/>
				)}
			</div>
			<DateInput
				value={date}
				onChange={setDate}
				max={todayISO()}
				aria-label="Paid on"
				inputClassName={FIELD}
			/>
			<Input
				value={note}
				onChange={(e) => setNote(e.target.value)}
				placeholder={
					entry ? "Note, e.g. switched to Max" : "What was it? e.g. upgrade"
				}
				aria-label="Note"
				maxLength={120}
				enterKeyHint="done"
				className={FIELD}
			/>
			{canApplyLater && (
				<label className="flex cursor-pointer items-center gap-2.5 text-sm">
					<input
						type="checkbox"
						checked={applyLater}
						onChange={(e) => setApplyLater(e.target.checked)}
						className="size-4"
						style={{ accentColor: accent }}
					/>
					Every payment after this one was this price too
				</label>
			)}
			<div className="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					disabled={!amountOk || !dateOk || busy}
					onClick={() => onSave(values())}
					className="h-11 rounded-xl px-4 md:h-9"
					style={{ background: accent, color: "var(--background)" }}
				>
					{entry?.status === "paid" ? "Save payment" : "Paid this"}
				</Button>
				{onSkip && (
					<Button
						type="button"
						variant="ghost"
						disabled={!dateOk || busy}
						onClick={() => onSkip({ ...values(), amount: 0 })}
						className="h-11 rounded-xl md:h-9"
					>
						Didn't pay
					</Button>
				)}
				{onRemove && (
					<Button
						type="button"
						variant="ghost"
						disabled={busy}
						onClick={onRemove}
						className="h-11 rounded-xl text-muted-foreground md:h-9"
					>
						{removeLabel}
					</Button>
				)}
				<Button
					type="button"
					variant="ghost"
					onClick={onCancel}
					className="ml-auto h-11 rounded-xl text-muted-foreground md:h-9"
				>
					Cancel
				</Button>
			</div>
		</div>
	);
}
