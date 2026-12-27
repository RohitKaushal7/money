import {
	type Bank,
	formatDate,
	itemColor,
	type RecurringExpense,
} from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Textarea } from "@money/ui/components/textarea";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { ArmedDelete } from "@/components/armed-delete";
import { DateInput } from "@/components/date-input";
import {
	FIELD,
	Group,
	Hero,
	InputRow,
	ItemSheet,
	itemVar,
	numeric,
	Segmented,
	SelectRow,
	Stats,
	SwitchRow,
} from "@/components/plan/item-sheet";
import {
	type CardApi,
	type CardForm,
	type CardView,
	comingUp,
	formOf,
	isDirty,
	notedLimit,
	problemIn,
	saveCard,
	shortDate,
} from "@/lib/cards";
import { useMoney } from "@/lib/currency";
import { haptics } from "@/lib/haptics";
import { client, orpc } from "@/utils/orpc";
import { UseLines } from "./use-lines";

const api: CardApi = {
	addCard: (input) => client.cards.add(input),
	updateCard: (input) => client.cards.update(input),
	updateBank: (input) => client.banks.update(input),
	addExpense: (input) => client.plan.addRecurring(input),
	updateExpense: (input) => client.plan.updateRecurring(input),
};

const digits = (max: number) => (v: string) =>
	v.replace(/\D/g, "").slice(0, max);
const day = digits(2);

/**
 * A card, read and edited in one sheet. Adding one asks the same things as questions, and any of them can be left
 * for later: only the name is needed.
 *
 * Mount it once per card (key it): its draft starts from `initial` and is never re-seeded from the server.
 */
export function CardSheet({
	open,
	initial,
	banks,
	cards,
	today,
	onClose,
}: {
	open: boolean;
	initial?: CardView;
	banks: Bank[];
	cards: CardView[];
	today: string;
	onClose: () => void;
}) {
	const { fmt } = useMoney();
	const qc = useQueryClient();
	// The id is state, not `initial.id`: a card just added stays open when something after it failed to save.
	const [id, setId] = useState(initial?.id ?? null);
	const [base, setBase] = useState(() => formOf(initial, banks));
	const [f, setF] = useState(base);
	const [pending, setPending] = useState(false);
	const set = (change: Partial<CardForm>) => setF((p) => ({ ...p, ...change }));
	const recurring = useQuery(orpc.plan.recurring.queryOptions()).data ?? [];

	const adding = initial === undefined;
	const accent = itemVar(itemColor(f.name));
	const problem = problemIn(f, today);
	const known = knownWords(cards);

	const save = async () => {
		setPending(true);
		try {
			const r = await saveCard(api, id, base, f, banks);
			haptics.saved();
			if (r.problem && r.base && r.now) {
				setId(r.id);
				setBase(r.base);
				setF(r.now);
				toast.error(r.problem);
			} else onClose();
		} catch (e) {
			toast.error(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
		} finally {
			setPending(false);
			qc.invalidateQueries();
		}
	};
	const remove = async () => {
		try {
			await client.cards.remove({ id: Number(id) });
			onClose();
		} catch (e) {
			toast.error(`Not deleted: ${e instanceof Error ? e.message : String(e)}`);
		} finally {
			qc.invalidateQueries();
		}
	};

	const which = (
		<Group key="which" title="Which card?">
			<BankRow f={f} set={set} banks={banks} />
			<Last4Row f={f} set={set} />
		</Group>
	);
	const why = (
		<TextGroup
			key="why"
			title={adding ? "Why did you get it?" : "Why you have it"}
			value={f.why}
			onChange={(v) => set({ why: v })}
			placeholder="e.g. free for life, and no markup abroad"
			maxLength={300}
		/>
	);
	const goodFor = (
		<UseLines
			key="good"
			title={adding ? "What do you use it for?" : "Use it for"}
			kind="good"
			rows={f.uses}
			known={known}
			onChange={(uses) => set({ uses })}
		/>
	);
	const nothingOn = (
		<UseLines
			key="bad"
			title={adding ? "What does it earn nothing on?" : "Earns nothing on"}
			kind="bad"
			rows={f.uses}
			known={known}
			onChange={(uses) => set({ uses })}
		/>
	);
	const fee = (
		<FeeGroup
			key="fee"
			title={adding ? "Does it have a yearly fee?" : "Yearly fee"}
			f={f}
			set={set}
			accent={accent}
			expenses={recurring}
			taken={cards.flatMap((c) =>
				c.id !== id && c.feeExpenseId ? [c.feeExpenseId] : [],
			)}
		/>
	);
	const dates = (
		<Group key="dates" title={adding ? "When is the bill?" : "Dates"}>
			<InputRow
				label="Bill day"
				value={f.billDay}
				onChange={(v) => set({ billDay: day(v) })}
				placeholder="Day of the month, 1–31"
				inputMode="decimal"
			/>
			<InputRow
				label="Due day"
				value={f.dueDay}
				onChange={(v) => set({ dueDay: day(v) })}
				placeholder="Day of the month, 1–31"
				inputMode="decimal"
			/>
			<InputRow
				label="Opened"
				value={f.opened}
				onChange={(v) => set({ opened: v })}
				placeholder="11-2023, or just 2023"
				maxLength={14}
			/>
		</Group>
	);
	const bankLimit = notedLimit(f, banks);
	const limit = (
		<Group key="limit" title={adding ? "What's the limit?" : "Limit"}>
			<div className="p-2">
				<Segmented
					label="Limit"
					value={f.limitKind}
					onChange={(limitKind) => set({ limitKind })}
					options={[
						{ value: "shared", label: "Shared with the bank" },
						{ value: "own", label: "Its own" },
					]}
					accent={accent}
				/>
			</div>
			{f.limitKind === "own" ? (
				<InputRow
					label="Its own limit, ₹"
					value={f.ownLimit}
					onChange={(v) => set({ ownLimit: numeric(v) })}
					placeholder="Amount"
					inputMode="decimal"
				/>
			) : !f.bank.trim() ? (
				<Note>Add its bank to note the limit its cards share.</Note>
			) : bankLimit !== undefined ? (
				<Note>
					{f.bank.trim()}'s limit is {fmt(bankLimit)}. Change it from the bank's
					name on the Cards page.
				</Note>
			) : (
				<InputRow
					label={`${f.bank.trim()}'s limit, ₹`}
					value={f.bankLimit}
					onChange={(v) => set({ bankLimit: numeric(v) })}
					placeholder="Not known"
					inputMode="decimal"
				/>
			)}
		</Group>
	);
	const notes = (
		<NotesGroup
			key="notes"
			title={adding ? "Anything else?" : "Notes"}
			value={f.notes}
			onChange={(v) => set({ notes: v })}
		/>
	);

	return (
		<ItemSheet
			open={open}
			label={initial ? initial.name : "New card"}
			accent={accent}
			dirty={isDirty(base, f, banks)}
			canSave={problem === undefined}
			saveLabel={id === null ? "Add card" : "Save"}
			pending={pending}
			hint={problem}
			onSave={save}
			onClose={onClose}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: only catches Enter from the name */}
			<div onKeyDown={adding ? finishField : undefined}>
				<Hero
					name={f.name}
					onName={(name) => set({ name })}
					placeholder={adding ? "What do you call it?" : "Name"}
					autoFocus={adding}
					caption={initial && captionOf(initial, banks)}
				/>
			</div>
			{adding ? (
				// biome-ignore lint/a11y/noStaticElementInteractions: only catches Enter from the fields inside
				<div className="flex flex-col gap-4" onKeyDown={finishField}>
					{which}
					{why}
					{goodFor}
					{nothingOn}
					{fee}
					{dates}
					{limit}
					{notes}
				</div>
			) : (
				<>
					<Upcoming card={initial} />
					<Decision f={f} set={set} accent={accent} />
					{why}
					{goodFor}
					{nothingOn}
					{fee}
					<Group title="Card">
						<BankRow f={f} set={set} banks={banks} />
						<Last4Row f={f} set={set} />
					</Group>
					{limit}
					{dates}
					<PaysFor card={initial} />
					{notes}
					<Closing f={f} set={set} base={base} accent={accent} today={today} />
					<Delete card={initial} recurring={recurring} onDelete={remove} />
				</>
			)}
		</ItemSheet>
	);
}

/**
 * While adding, Enter finishes a field instead of saving: with only a name needed, it would otherwise save the card
 * and close the sheet before the questions below were even seen.
 */
function finishField(e: KeyboardEvent) {
	if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
	e.preventDefault();
	e.target.blur();
}

type SetForm = (change: Partial<CardForm>) => void;

function Note({ children }: { children: ReactNode }) {
	return (
		<p className="px-3.5 py-3 text-muted-foreground text-xs leading-relaxed">
			{children}
		</p>
	);
}

/** Every word on every card's lines, so the same thing gets the same name. */
function knownWords(cards: CardView[]): string[] {
	return [
		...new Set(cards.flatMap((c) => c.uses.flatMap((u) => u.words))),
	].sort((a, b) => a.localeCompare(b));
}

function captionOf(card: CardView, banks: Bank[]): string {
	const bank = banks.find((b) => b.id === card.bankId)?.name;
	return [
		bank,
		card.last4 ? `ending ${card.last4}` : null,
		card.closedOn ? `closed ${formatDate(card.closedOn)}` : null,
	]
		.filter(Boolean)
		.join(" · ");
}

function BankRow({
	f,
	set,
	banks,
}: {
	f: CardForm;
	set: SetForm;
	banks: Bank[];
}) {
	const others = banks.filter(
		(b) => b.name.toLowerCase() !== f.bank.trim().toLowerCase(),
	);
	return (
		<div>
			<InputRow
				label="Bank"
				value={f.bank}
				onChange={(bank) => set({ bank })}
				placeholder="Not noted"
				maxLength={60}
			/>
			{!f.bank.trim() && others.length > 0 && (
				<div className="flex flex-wrap gap-1.5 px-3.5 pb-3">
					{others.map((b) => (
						<button
							key={b.id}
							type="button"
							onClick={() => set({ bank: b.name })}
							className="min-h-9 cursor-pointer rounded-full border border-border px-3 text-muted-foreground text-sm transition-colors hover:bg-secondary hover:text-foreground md:min-h-7 md:text-xs"
						>
							{b.name}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

function Last4Row({ f, set }: { f: CardForm; set: SetForm }) {
	return (
		<InputRow
			label="Last 4 digits"
			value={f.last4}
			// Only ever four: a whole number pasted here keeps its end and forgets the rest.
			onChange={(v) => set({ last4: v.replace(/\D/g, "").slice(-4) })}
			placeholder="Optional"
			inputMode="decimal"
		/>
	);
}

function TextGroup({
	title,
	value,
	onChange,
	placeholder,
	maxLength,
}: {
	title: string;
	value: string;
	onChange: (v: string) => void;
	placeholder: string;
	maxLength: number;
}) {
	return (
		<section className="flex flex-col gap-1.5">
			<h3 className="px-3 text-muted-foreground text-xs">{title}</h3>
			<Textarea
				value={value}
				onChange={(e) => onChange(e.target.value)}
				placeholder={placeholder}
				aria-label={title}
				maxLength={maxLength}
				rows={2}
				className="rounded-2xl border-transparent bg-secondary/60 px-3.5 py-3 text-base md:text-sm dark:bg-secondary/60"
			/>
		</section>
	);
}

/** Notes can be long, since an LLM may have written them: a few lines until asked for all of them. */
function NotesGroup({
	title,
	value,
	onChange,
}: {
	title: string;
	value: string;
	onChange: (v: string) => void;
}) {
	const long = value.split("\n").length > 6 || value.length > 400;
	const [all, setAll] = useState(!long);
	if (all)
		return (
			<TextGroup
				title={title}
				value={value}
				onChange={onChange}
				placeholder="Terms, offers, anything worth remembering"
				maxLength={Math.max(20_000, value.length)}
			/>
		);
	return (
		<section className="flex flex-col gap-1.5">
			<h3 className="px-3 text-muted-foreground text-xs">{title}</h3>
			<div className="flex flex-col items-start gap-1 rounded-2xl bg-secondary/60 px-3.5 py-3">
				<p className="line-clamp-6 w-full whitespace-pre-line text-sm [overflow-wrap:anywhere]">
					{value}
				</p>
				<Button
					type="button"
					variant="ghost"
					onClick={() => setAll(true)}
					className="-ml-2.5 h-11 rounded-xl text-muted-foreground md:h-8"
				>
					Show all and edit
				</Button>
			</div>
		</section>
	);
}

function Upcoming({ card }: { card: CardView }) {
	if (card.closedOn) return null;
	const { nextBill, nextDue, payBy } = card.dates;
	const stats = [
		{ label: "Next bill", date: nextBill },
		{ label: "Next due", date: nextDue },
		{ label: "Spent today, due", date: payBy },
	].flatMap(({ label, date }) =>
		date ? [{ label, value: shortDate(date) }] : [],
	);
	const more = comingUp(card);
	if (stats.length === 0 && more.length === 0) return null;
	return (
		<div className="flex flex-col gap-2">
			{stats.length > 0 && <Stats items={stats} />}
			{more.length > 0 && (
				<p className="text-center text-muted-foreground text-xs">
					{more.join(" · ")}
				</p>
			)}
		</div>
	);
}

/** Whether it is used and whether it stays: the owner's call, so nothing here is filled in for them. */
function Decision({
	f,
	set,
	accent,
}: {
	f: CardForm;
	set: SetForm;
	accent: string;
}) {
	// Tapping the answer that is already picked takes it back.
	return (
		<Group title="Do you use it, and does it stay?">
			<div className="flex flex-col gap-1.5 p-2">
				<Segmented
					label="Use"
					value={f.usage}
					onChange={(v) => set({ usage: v === f.usage ? "" : v })}
					options={[
						{ value: "regular", label: "Regular" },
						{ value: "rare", label: "Rare" },
						{ value: "unused", label: "Unused" },
					]}
					accent={accent}
				/>
				<Segmented
					label="Verdict"
					value={f.verdict}
					onChange={(v) => set({ verdict: v === f.verdict ? "" : v })}
					options={[
						{ value: "keep", label: "Keep" },
						{ value: "unsure", label: "Unsure" },
						{ value: "close", label: "Close" },
					]}
					accent={accent}
				/>
			</div>
		</Group>
	);
}

function FeeGroup({
	title,
	f,
	set,
	accent,
	expenses,
	taken,
}: {
	title: string;
	f: CardForm;
	set: SetForm;
	accent: string;
	expenses: RecurringExpense[];
	/** expenses that are already another card's fee */
	taken: string[];
}) {
	const { fmtNative } = useMoney();
	const options = expenses
		.filter((e) => !taken.includes(e.id))
		.sort(
			(a, b) =>
				Number(b.cadence === "yearly") - Number(a.cadence === "yearly") ||
				a.name.localeCompare(b.name),
		)
		.map((e) => ({
			value: e.id,
			label: `${e.name}, ${fmtNative(e.amount, e.currency ?? "INR")}`,
		}));
	const missing =
		f.feeExpenseId !== "" && !expenses.some((e) => e.id === f.feeExpenseId);
	return (
		<Group title={title}>
			<div className="p-2">
				<Segmented
					label={title}
					value={f.feeKind}
					onChange={(v) => set({ feeKind: v === f.feeKind ? "" : v })}
					options={[
						{ value: "free", label: "Free for life" },
						{ value: "amount", label: "Amount" },
						{ value: "plan", label: "In Plan" },
					]}
					accent={accent}
				/>
			</div>
			{f.feeKind === "amount" && (
				<InputRow
					label="A year with GST, ₹"
					value={f.feeAmount}
					onChange={(v) => set({ feeAmount: numeric(v) })}
					placeholder="590"
					inputMode="decimal"
				/>
			)}
			{f.feeKind === "amount" && Number(f.feeAmount) > 0 && (
				<SwitchRow
					label="Add this fee to Plan"
					checked={f.addFeeToPlan}
					onChange={(addFeeToPlan) => set({ addFeeToPlan })}
					note="Only what is in Plan counts in your monthly expenses"
					accent={accent}
				/>
			)}
			{f.feeKind === "plan" && (
				<SelectRow
					label="Expense"
					value={f.feeExpenseId}
					onChange={(feeExpenseId) => set({ feeExpenseId })}
					options={[
						...(f.feeExpenseId === ""
							? [{ value: "", label: "Pick one" }]
							: missing
								? [{ value: f.feeExpenseId, label: "No longer in Plan" }]
								: []),
						...options,
					]}
				/>
			)}
			{(f.feeKind === "amount" || f.feeKind === "plan") && (
				<InputRow
					label="Waived if"
					value={f.feeWaiver}
					onChange={(feeWaiver) => set({ feeWaiver })}
					placeholder="e.g. you spend ₹2L a year"
					maxLength={160}
				/>
			)}
		</Group>
	);
}

function PaysFor({ card }: { card: CardView }) {
	if (card.paysFor.length === 0) return null;
	return (
		<Group title="Pays for, in Plan">
			{card.paysFor.map((e) => (
				<Link
					key={e.id}
					to="/plan"
					search={{ expense: e.id }}
					className="flex min-h-13 items-center gap-3 px-3.5 text-[0.9375rem] transition-colors hover:bg-secondary md:min-h-11 md:text-sm"
				>
					<span className="min-w-0 flex-1 truncate">{e.name}</span>
					<ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
				</Link>
			))}
		</Group>
	);
}

function Closing({
	f,
	set,
	base,
	accent,
	today,
}: {
	f: CardForm;
	set: SetForm;
	base: CardForm;
	accent: string;
	today: string;
}) {
	const closed = f.closedOn !== "";
	const closing = closed && base.closedOn === "";
	const reopening = !closed && base.closedOn !== "";
	return (
		<Group>
			<SwitchRow
				label="This card is closed"
				checked={closed}
				onChange={(on) => set({ closedOn: on ? base.closedOn || today : "" })}
				accent={accent}
			/>
			{closed && (
				<div className="flex min-h-13 items-center gap-3 px-3.5 py-1.5 text-[0.9375rem] md:min-h-11 md:text-sm">
					<span className="flex-1">Closed on</span>
					<DateInput
						value={f.closedOn}
						// Emptying the field isn't reopening the card; the switch does that.
						onChange={(v) => set({ closedOn: v || null })}
						max={today}
						aria-label="Closed on"
						className="w-44"
						inputClassName={FIELD}
					/>
				</div>
			)}
			{closing && base.feeLive && (
				<SwitchRow
					label="End its yearly fee in Plan"
					checked={f.endFee}
					onChange={(endFee) => set({ endFee })}
					note="From the closing date, so it stops counting in your expenses"
					accent={accent}
				/>
			)}
			{reopening && base.feeKind === "plan" && !base.feeLive && (
				<Note>
					Its fee in Plan has ended. Restart it there if it charges again.
				</Note>
			)}
		</Group>
	);
}

function Delete({
	card,
	recurring,
	onDelete,
}: {
	card: CardView;
	recurring: RecurringExpense[];
	onDelete: () => void;
}) {
	const inPlan = recurring.some(
		(e) => e.paidCardId === card.id || e.id === card.feeExpenseId,
	);
	return inPlan ? (
		<p className="px-3 text-center text-muted-foreground text-xs">
			It can't be deleted while Plan pays something with it or holds its fee. If
			you no longer have it, mark it closed.
		</p>
	) : (
		<ArmedDelete
			onConfirm={onDelete}
			label="Delete card"
			size="sm"
			className="h-12 w-full rounded-2xl border border-border text-destructive text-sm md:h-10"
		/>
	);
}
