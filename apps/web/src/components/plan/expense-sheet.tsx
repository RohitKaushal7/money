import {
	CATEGORIES,
	CATEGORY_BY_KEY,
	convert,
	daysUntil,
	formatDate,
	type ItemColor,
	isExpired,
	isItemColor,
	itemColor,
	monthlyAmount,
	nextPayment,
	paymentsSoFar,
	type RecurringExpense,
	toISODate,
} from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Input } from "@money/ui/components/input";
import { Select } from "@money/ui/components/select";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, CreditCard } from "lucide-react";
import { useMemo, useState } from "react";
import { ArmedDelete } from "@/components/armed-delete";
import { DateInput } from "@/components/date-input";
import type { Suggestion } from "@/components/suggest-input";
import { suggestionsFrom } from "@/components/suggest-input";
import { MoneyNative, useMoney } from "@/lib/currency";
import { orpc } from "@/utils/orpc";
import {
	Chips,
	FIELD,
	Group,
	Hero,
	InputRow,
	ItemSheet,
	itemVar,
	numeric,
	Row,
	Segmented,
	SelectRow,
	Swatches,
	SwitchRow,
	tint,
	todayISO,
} from "./item-sheet";
import { PaymentHistorySection } from "./payment-history";

export type ExpenseCadence = "monthly" | "quarterly" | "half_yearly" | "yearly";

export interface RecurringDraft {
	name: string;
	amount: number;
	cadence: ExpenseCadence;
	category?: string;
	currency?: string;
	/** First payment. Optional — an undated expense still counts, it just has no schedule. */
	startDate?: string;
	/** Last payment. Optional; once past, the expense stops counting toward coverage. */
	endDate?: string;
	/** free text; `null` clears it */
	paidWith?: string | null;
	/** push a reminder before each charge; only effective on a dated expense */
	remind: boolean;
	/** the line under the name; `null` clears it */
	notes: string | null;
	/** a picked colour; `null` = dealt from the name */
	color: ItemColor | null;
}

const CADENCES: { value: ExpenseCadence; label: string; every: string }[] = [
	{ value: "monthly", label: "Monthly", every: "Every month" },
	{ value: "quarterly", label: "Quarterly", every: "Every quarter" },
	{ value: "half_yearly", label: "6-monthly", every: "Every 6 months" },
	{ value: "yearly", label: "Yearly", every: "Every year" },
];
const CADENCE_BY = new Map(CADENCES.map((c) => [c.value, c]));
/** "/mo" after the hero figure — the period the amount is charged per. */
const PER: Record<ExpenseCadence, string> = {
	monthly: "/mo",
	quarterly: "/qtr",
	half_yearly: "/6mo",
	yearly: "/yr",
};

const CATEGORY_OPTIONS = [
	{ value: "", label: "None" },
	...CATEGORIES.filter((c) => c.kind === "expense").map((c) => ({
		value: c.key,
		label: c.label,
	})),
];

/** Common ways a bill is paid, offered until the owner has used their own wording. */
const PAYMENT_METHODS = [
	"UPI AutoPay",
	"UPI",
	"Auto-debit",
	"Debit card",
	"Net banking",
	"Cash",
];

/**
 * What "Paid with" suggests: what the owner has already written (most used first), then their active
 * cards, then the common methods — each only once, whatever its case.
 */
function usePaidWithSuggestions(): Suggestion[] {
	const recurring = useQuery(orpc.plan.recurring.queryOptions());
	const cardsQ = useQuery(orpc.cards.list.queryOptions());
	return useMemo(() => {
		const used = suggestionsFrom(
			(recurring.data ?? []).map((e) => e.paidWith),
			"expense",
		);
		const seen = new Set(used.map((s) => s.value.toLowerCase()));
		const more: Suggestion[] = [];
		const add = (value: string, hint: string) => {
			if (seen.has(value.toLowerCase())) return;
			seen.add(value.toLowerCase());
			more.push({ value, hint });
		};
		for (const c of cardsQ.data?.cards ?? [])
			if (!c.closedOn) add(c.name, "card");
		for (const m of PAYMENT_METHODS) add(m, "");
		return [...used, ...more];
	}, [recurring.data, cardsQ.data]);
}

/** "Fri, 1 Jan 2027" — a payment date the way you'd say it, not the way it's stored. */
function longDate(iso: string): string {
	const [y, m, d] = iso.split("-").map(Number);
	if (!y || !m || !d) return iso;
	return new Intl.DateTimeFormat("en-IN", {
		weekday: "short",
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(new Date(Date.UTC(y, m - 1, d)));
}

/** "Jul 2024" */
function monthYear(iso: string): string {
	const [y, m] = iso.split("-").map(Number);
	if (!y || !m) return iso;
	return new Intl.DateTimeFormat("en-IN", {
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(new Date(Date.UTC(y, m - 1, 1)));
}

function countdown(days: number): string {
	if (days <= 0) return "today";
	if (days === 1) return "tomorrow";
	if (days <= 60) return `in ${days} days`;
	return `in ${Math.round(days / 30)} months`;
}

interface State {
	name: string;
	amount: string;
	currency: string;
	cadence: ExpenseCadence;
	category: string;
	paidWith: string;
	/** `YYYY-MM-DD`, `""` for none, `null` while the typed text isn't a date yet */
	start: string | null;
	end: string | null;
	remind: boolean;
	notes: string;
	color: ItemColor | null;
}

function stateOf(e?: RecurringExpense): State {
	return {
		name: e?.name ?? "",
		amount: e?.amount != null ? String(e.amount) : "",
		currency: e?.currency ?? "INR",
		cadence: (e?.cadence as ExpenseCadence) ?? "monthly",
		category: e?.category ?? "",
		paidWith: e?.paidWith ?? "",
		start: toISODate(e?.startDate) ?? "",
		end: toISODate(e?.endDate) ?? "",
		remind: e?.remind ?? true,
		notes: e?.notes ?? "",
		color: isItemColor(e?.color) ? e.color : null,
	};
}

/** What Save sends. Every clearable field is always sent, so emptying one erases what was stored. */
function draftOf(s: State): RecurringDraft {
	const d: RecurringDraft = {
		name: s.name.trim(),
		amount: Number(s.amount),
		cadence: s.cadence,
		currency: s.currency,
		startDate: s.start ?? "",
		endDate: s.end ?? "",
		remind: s.remind,
		paidWith: s.paidWith.trim() || null,
		notes: s.notes.trim() || null,
		color: s.color,
	};
	if (s.category.trim()) d.category = s.category.trim();
	return d;
}

type RowKey = "amount" | "cadence" | "start" | "end" | "paidWith" | "color";

/**
 * A recurring expense, read and edited in one sheet. `initial` absent = adding a new one.
 *
 * Mount it once per item (key it by id): its draft starts from `initial` and is never re-seeded.
 */
export function ExpenseSheet({
	open,
	initial,
	pending,
	onSave,
	onDelete,
	onClose,
}: {
	open: boolean;
	initial?: RecurringExpense;
	pending?: boolean;
	onSave: (d: RecurringDraft) => void;
	onDelete?: () => void;
	onClose: () => void;
}) {
	const { enabled, fmt, rates } = useMoney();
	const today = todayISO();
	const [base] = useState(() => stateOf(initial));
	const [s, setS] = useState(base);
	const set = <K extends keyof State>(k: K, v: State[K]) =>
		setS((p) => ({ ...p, [k]: v }));
	// A new expense opens on its amount, the one thing it can't be saved without besides the name.
	const [openRow, setOpenRow] = useState<RowKey | null>(
		initial ? null : "amount",
	);
	const toggle = (k: RowKey) => setOpenRow((o) => (o === k ? null : k));

	const paidWithSuggestions = usePaidWithSuggestions();
	const paidWithCard = (
		useQuery(orpc.cards.list.queryOptions()).data?.cards ?? []
	).some(
		(c) =>
			!c.closedOn && c.name.toLowerCase() === s.paidWith.trim().toLowerCase(),
	);
	const prefs = useQuery(orpc.notifications.prefs.queryOptions()).data;
	const reminderDays = prefs?.kinds.subscription_due.days;

	const draft = draftOf(s);
	const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(base));
	const amountOk = s.amount !== "" && Number.isFinite(draft.amount);
	const datesOk = s.start != null && s.end != null;
	const canSave = !!draft.name && amountOk && datesOk;
	const hint = !draft.name
		? "Give it a name"
		: !amountOk
			? "Add the amount"
			: !datesOk
				? "One of the dates isn't a real day"
				: undefined;

	// The expense as it would be saved, for everything derived: the banner, the history, the hero.
	const exp: RecurringExpense = {
		id: initial?.id ?? "",
		name: draft.name,
		amount: amountOk ? draft.amount : 0,
		currency: s.currency,
		cadence: s.cadence,
		active: initial?.active ?? true,
		startDate: s.start || undefined,
		endDate: s.end || undefined,
	};
	const colorKey = itemColor(s.name, s.color);
	const accent = itemVar(colorKey);
	const expired = isExpired(exp, today);
	const next = nextPayment(exp, today);
	const paid = paymentsSoFar(exp, today);
	const monthlyInr = convert(
		monthlyAmount(exp, today),
		s.currency,
		"INR",
		rates,
	);
	const hasDate = !!(s.start || s.end);
	const multiCurrency = enabled.length > 1;

	const caption = [
		CADENCE_BY.get(s.cadence)?.every,
		s.category ? (CATEGORY_BY_KEY.get(s.category)?.label ?? s.category) : null,
		// A yearly bill: say what it is per month in rupees, which is what coverage counts. (A monthly foreign
		// bill needs no help — the hero already shows it in rupees.)
		s.cadence !== "monthly" && monthlyInr > 0 && !expired
			? `≈ ${fmt(monthlyInr)} a month`
			: null,
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<ItemSheet
			open={open}
			label={initial ? (initial.name ?? "Expense") : "New recurring expense"}
			accent={accent}
			dirty={dirty}
			canSave={canSave}
			saveLabel={initial ? "Save" : "Add expense"}
			pending={pending}
			hint={hint}
			onSave={() => onSave(draft)}
			onClose={onClose}
		>
			<Hero
				name={s.name}
				onName={(v) => set("name", v)}
				color={s.color}
				onMonogram={() => toggle("color")}
				placeholder={initial ? "Name" : "What is it? e.g. Netflix"}
				autoFocus={!initial}
				figure={
					amountOk ? (
						<>
							<MoneyNative amount={draft.amount} code={s.currency} />
							<span className="ml-0.5 font-sans text-base text-muted-foreground">
								{PER[s.cadence]}
							</span>
						</>
					) : (
						<span className="text-muted-foreground/50">—</span>
					)
				}
				caption={caption}
			/>

			{/* What's about to happen, which is the question you open a subscription to answer. */}
			{expired ? (
				<div
					className="rounded-2xl px-4 py-3 text-sm"
					style={{ background: tint("var(--uncovered)", 12) }}
				>
					Ended {formatDate(exp.endDate)} — no longer counted toward coverage.
				</div>
			) : next ? (
				<div
					className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3"
					style={{ background: tint(accent, 16) }}
				>
					<div className="min-w-0">
						<p className="text-muted-foreground text-xs">Next charge</p>
						<p className="font-medium">{longDate(next)}</p>
					</div>
					<p className="tnum shrink-0 font-semibold" style={{ color: accent }}>
						{countdown(daysUntil(next, today))}
					</p>
				</div>
			) : !s.start ? (
				<button
					type="button"
					onClick={() => setOpenRow("start")}
					className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-border border-dashed px-4 py-3 text-left text-muted-foreground text-sm transition-colors hover:bg-secondary/40"
				>
					<CalendarClock className="size-4 shrink-0" />
					Add the first payment date to see when it next charges and get
					reminders.
				</button>
			) : null}

			<Group title="Payment">
				<Row
					label="Amount"
					value={
						amountOk ? (
							<MoneyNative amount={draft.amount} code={s.currency} />
						) : undefined
					}
					placeholder="Add"
					open={openRow === "amount"}
					onToggle={() => toggle("amount")}
					accent={accent}
				>
					<div className="flex gap-2">
						<Input
							type="text"
							inputMode="decimal"
							value={s.amount}
							onChange={(e) => set("amount", numeric(e.target.value))}
							placeholder="0"
							aria-label="Amount"
							autoFocus={!!initial}
							enterKeyHint="done"
							className={`${FIELD} tnum flex-1 text-lg md:text-base`}
						/>
						{multiCurrency && (
							<Select
								value={s.currency}
								onValueChange={(v) => set("currency", v)}
								options={enabled.map((c) => ({
									value: c.code,
									label: `${c.symbol} ${c.code}`,
								}))}
								sheetTitle="Currency"
								aria-label="Currency"
								className={`${FIELD} w-28 shrink-0`}
							/>
						)}
					</div>
				</Row>
				<Row
					label="Repeats"
					value={CADENCE_BY.get(s.cadence)?.label}
					open={openRow === "cadence"}
					onToggle={() => toggle("cadence")}
					accent={accent}
				>
					<Segmented
						label="Repeats"
						value={s.cadence}
						onChange={(v) => set("cadence", v)}
						options={CADENCES}
						accent={accent}
					/>
				</Row>
				<Row
					label="First payment"
					value={s.start ? formatDate(s.start) : undefined}
					placeholder="Not set"
					open={openRow === "start"}
					onToggle={() => toggle("start")}
					accent={accent}
				>
					<DateEditor
						value={s.start}
						onChange={(v) => set("start", v)}
						max={s.end || undefined}
						label="First payment"
					/>
				</Row>
				<Row
					label="Last payment"
					value={s.end ? formatDate(s.end) : undefined}
					placeholder="Never"
					open={openRow === "end"}
					onToggle={() => toggle("end")}
					accent={accent}
				>
					<DateEditor
						value={s.end}
						onChange={(v) => set("end", v)}
						min={s.start || undefined}
						label="Last payment"
					/>
				</Row>
			</Group>

			<Group title="Details">
				<SelectRow
					label="Category"
					value={s.category}
					onChange={(v) => set("category", v)}
					options={CATEGORY_OPTIONS}
				/>
				<Row
					label="Paid with"
					value={
						s.paidWith.trim() ? (
							<>
								{paidWithCard && (
									<CreditCard
										className="mr-1.5 inline size-3.5 align-[-0.15em]"
										aria-label="One of your cards"
									/>
								)}
								{s.paidWith.trim()}
							</>
						) : undefined
					}
					placeholder="Not set"
					open={openRow === "paidWith"}
					onToggle={() => toggle("paidWith")}
					accent={accent}
				>
					<Chips
						value={s.paidWith}
						onChange={(v) => set("paidWith", v)}
						options={paidWithSuggestions.slice(0, 8)}
						accent={accent}
					/>
					<Input
						value={s.paidWith}
						onChange={(e) => set("paidWith", e.target.value)}
						placeholder="Or type it: a card's name, UPI AutoPay…"
						aria-label="Paid with"
						maxLength={80}
						enterKeyHint="done"
						className={FIELD}
					/>
				</Row>
				<InputRow
					label="Note"
					value={s.notes}
					onChange={(v) => set("notes", v)}
					placeholder="e.g. Max 5x plan"
					maxLength={120}
				/>
				<Row
					label="Colour"
					value={
						<span className="inline-flex items-center gap-2">
							<span
								className="size-3.5 rounded-full"
								style={{ background: accent }}
							/>
							{s.color ? "Picked" : "Auto"}
						</span>
					}
					open={openRow === "color"}
					onToggle={() => toggle("color")}
					accent={accent}
				>
					<Swatches
						name={s.name}
						value={s.color}
						onChange={(v) => set("color", v)}
					/>
				</Row>
			</Group>

			<Group>
				<SwitchRow
					label="Remind me before it charges"
					checked={s.remind}
					onChange={(v) => set("remind", v)}
					disabled={!hasDate}
					note={
						!hasDate
							? "Needs a first or last payment date"
							: s.remind && reminderDays != null
								? `${reminderDays} ${reminderDays === 1 ? "day" : "days"} before, set in Settings → Notifications`
								: undefined
					}
					accent={accent}
				/>
			</Group>

			{initial?.id ? (
				<PaymentHistorySection
					expenseId={Number(initial.id)}
					accent={accent}
					upcoming={next != null}
				/>
			) : (
				paid > 0 &&
				s.start && (
					<History
						count={paid}
						since={s.start}
						total={exp.amount * paid}
						currency={s.currency}
						upcoming={next != null}
						accent={accent}
					/>
				)
			)}

			{onDelete && (
				<ArmedDelete
					onConfirm={onDelete}
					label="Delete expense"
					size="sm"
					className="h-12 w-full rounded-2xl border border-border text-destructive text-sm md:h-10"
				/>
			)}
		</ItemSheet>
	);
}

/** A date field with a Clear beside it — for the optional dates, where "none" is a real answer. */
function DateEditor({
	value,
	onChange,
	min,
	max,
	label,
}: {
	value: string | null;
	onChange: (v: string | null) => void;
	min?: string;
	max?: string;
	label: string;
}) {
	return (
		<div className="flex gap-2">
			<DateInput
				value={value}
				onChange={onChange}
				min={min}
				max={max}
				aria-label={label}
				className="flex-1"
				inputClassName={FIELD}
			/>
			{value !== "" && (
				<Button
					type="button"
					variant="ghost"
					onClick={() => onChange("")}
					className="h-11 rounded-xl md:h-9"
				>
					Clear
				</Button>
			)}
		</div>
	);
}

/** Bars beyond this are summarised by the count, not drawn: a 2019 monthly bill would be 80 slivers. */
const MAX_BARS = 24;

/**
 * For an expense not saved yet: every payment the schedule says has happened, one bar each, with the next
 * one dashed. All bars are the same height because there is only one price so far. Once saved, the sheet
 * shows the real, editable history instead (`PaymentHistorySection`).
 */
function History({
	count,
	since,
	total,
	currency,
	upcoming,
	accent,
}: {
	count: number;
	since: string;
	total: number;
	currency: string;
	upcoming: boolean;
	accent: string;
}) {
	const shown = Math.min(count, MAX_BARS);
	return (
		<section className="flex flex-col gap-2.5 rounded-2xl bg-secondary/60 px-4 py-3.5">
			<div>
				<p className="text-muted-foreground text-xs">
					{count} {count === 1 ? "payment" : "payments"} since{" "}
					{monthYear(since)}
				</p>
				<p className="tnum font-display font-medium text-xl">
					≈ <MoneyNative amount={total} code={currency} />
				</p>
			</div>
			<div className="flex h-10 items-end gap-[3px]" aria-hidden="true">
				{count > MAX_BARS && (
					<span className="self-center pr-1 text-muted-foreground text-xs">
						+{count - MAX_BARS}
					</span>
				)}
				{Array.from({ length: shown }, (_, i) => (
					<span
						key={i}
						className="h-full max-w-4 flex-1 rounded-t-[3px]"
						style={{ background: tint(accent, i === shown - 1 ? 85 : 50) }}
					/>
				))}
				{upcoming && (
					<span
						className="h-full max-w-4 flex-1 rounded-t-[3px] border-[1.5px] border-dashed"
						style={{ borderColor: accent }}
					/>
				)}
			</div>
			<p className="text-muted-foreground text-xs">
				Estimated from the schedule: it assumes the price never changed and
				nothing was missed.
			</p>
		</section>
	);
}
