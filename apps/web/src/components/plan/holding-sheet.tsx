import {
	daysUntil,
	formatDate,
	INVESTMENT_TYPES,
	type Investment,
	type InvestmentType,
	type ItemColor,
	isISODate,
	isItemColor,
	isMatured,
	itemColor,
	taxedAs,
} from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Input } from "@money/ui/components/input";
import { Select } from "@money/ui/components/select";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ArmedDelete } from "@/components/armed-delete";
import { DateInput } from "@/components/date-input";
import { suggestionsFrom } from "@/components/suggest-input";
import { MoneyNative, useMoney } from "@/lib/currency";
import { clubbingNote, usePeople } from "@/lib/people";
import { usePlanPeriod } from "@/lib/period";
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
	Stats,
	Swatches,
	SwitchRow,
	todayISO,
} from "./item-sheet";
import { PersonForm } from "./person-form";

type IncomeClass = "income" | "growth";
type Payout = "cash" | "accrue";

export interface InvestmentDraft {
	name: string;
	type: InvestmentType;
	incomeClass: IncomeClass;
	group?: string;
	payout?: Payout;
	platform?: string;
	currentValue?: number;
	annualRate?: number;
	/** `null` clears a stored figure (an edit whose field was emptied). */
	expectedMonthlyInterest?: number | null;
	maturityDate?: string;
	currency?: string;
	/** the line under the name; `null` clears it */
	notes: string | null;
	/** a picked colour; `null` = dealt from the name */
	color: ItemColor | null;
	/** whose name it is in; `null` = the owner's */
	ownerId: number | null;
	taxFree: boolean;
	countsInPlan: boolean;
}

/** What a new holding starts with, when it is added from someone's own section. */
export interface HoldingDefaults {
	name?: string;
	type?: InvestmentType;
	ownerId?: string;
	countsInPlan?: boolean;
}

export const TYPE_LABEL: Record<InvestmentType, string> = {
	bond: "Bond",
	p2p: "P2P",
	fd: "FD",
	ncd: "NCD",
	savings: "Savings",
	equity: "Equity",
	mutual_fund: "Mutual fund",
	gold: "Gold",
	other: "Other",
};

/** Stands in for a holding that isn't saved yet where only its owner matters. */
const NO_HOLDING: Investment = {
	id: "",
	name: "",
	type: "other",
	incomeClass: "income",
	valuationSource: "manual",
	isPassiveIncomeSource: false,
	active: true,
};

/** Groups and platforms already in use, most-used first. */
function useHoldingSuggestions() {
	const { data } = useQuery(orpc.plan.investments.queryOptions());
	return useMemo(() => {
		const rows = data ?? [];
		return {
			groups: suggestionsFrom(
				rows.map((i) => i.group),
				"holding",
			),
			platforms: suggestionsFrom(
				rows.map((i) => i.platform),
				"holding",
			),
		};
	}, [data]);
}

interface State {
	cls: IncomeClass;
	payout: Payout;
	name: string;
	type: InvestmentType;
	group: string;
	platform: string;
	currency: string;
	value: string;
	ratePct: string;
	monthly: string;
	/** `YYYY-MM-DD`, `""` for none, `null` while the typed text isn't a date yet; a legacy unreadable value
	 *  shows as typed, flagged, until it's fixed */
	maturity: string | null;
	notes: string;
	color: ItemColor | null;
	/** a person's id, or `ME` */
	owner: string;
	taxFree: boolean;
	counts: boolean;
}

/** The owner option for the app's own user, and the one that opens the form for a new person. */
const ME = "me";
const ADD_PERSON = "add";

function stateOf(i?: Investment, defaults?: HoldingDefaults): State {
	return {
		cls: i?.incomeClass ?? "income",
		payout: (i?.payout as Payout) ?? "cash",
		name: i?.name ?? defaults?.name ?? "",
		type: i?.type ?? defaults?.type ?? "bond",
		group: i?.group ?? "",
		platform: i?.platform ?? "",
		currency: i?.currency ?? "INR",
		value: i?.currentValue != null ? String(i.currentValue) : "",
		// Exact, not rounded: rounding here re-saved 7.75% as 7.8% on any edit. toFixed(6) only strips float
		// noise (0.0775 × 100 = 7.750000000000001); Number() then drops the trailing zeros.
		ratePct:
			i?.annualRate != null
				? String(Number((i.annualRate * 100).toFixed(6)))
				: "",
		monthly:
			i?.expectedMonthlyInterest != null
				? String(i.expectedMonthlyInterest)
				: "",
		maturity: i?.maturityDate ?? "",
		notes: i?.notes ?? "",
		color: isItemColor(i?.color) ? i.color : null,
		owner: (i ? i.ownerId : defaults?.ownerId) ?? ME,
		taxFree: i?.taxFree ?? false,
		counts: (i ? i.countsInPlan : defaults?.countsInPlan) ?? true,
	};
}

function draftOf(
	s: State,
	editing: boolean,
	hadMonthly: boolean,
): InvestmentDraft {
	const d: InvestmentDraft = {
		name: s.name.trim(),
		type: s.type,
		incomeClass: s.cls,
		currency: s.currency,
		notes: s.notes.trim() || null,
		color: s.color,
		ownerId: s.owner === ME ? null : Number(s.owner),
		taxFree: s.taxFree,
		countsInPlan: s.counts,
	};
	if (s.group.trim()) d.group = s.group.trim();
	if (s.platform.trim()) d.platform = s.platform.trim();
	if (s.value) d.currentValue = Number(s.value);
	if (s.ratePct) d.annualRate = Number(s.ratePct) / 100;
	// An edit always sends it, so emptying the field clears the stored date; a new holding omits it.
	if (s.maturity || editing) d.maturityDate = s.maturity ?? "";
	if (s.cls === "income") {
		d.payout = s.payout;
		if (s.monthly) d.expectedMonthlyInterest = Number(s.monthly);
		// Emptied on an edit: clear the stored figure, so income falls back to rate × value.
		else if (hadMonthly) d.expectedMonthlyInterest = null;
	}
	return d;
}

type RowKey =
	| "value"
	| "kind"
	| "payout"
	| "maturity"
	| "group"
	| "platform"
	| "color";

/**
 * A holding, read and edited in one sheet. `initial` absent = adding a new one.
 *
 * `monthly` is what the holding returns a month in INR, in the current tax mode (the rollup's figure, which
 * the sheet can't recompute without the tax settings), and `expenses` the plan's monthly recurring total —
 * together they say how much of the bills this one holding pays.
 */
export function HoldingSheet({
	open,
	initial,
	defaults,
	monthly,
	expenses,
	pending,
	onSave,
	onDelete,
	onClose,
}: {
	open: boolean;
	initial?: Investment;
	defaults?: HoldingDefaults;
	monthly?: number;
	expenses?: number;
	pending?: boolean;
	onSave: (d: InvestmentDraft) => void;
	onDelete?: () => void;
	onClose: () => void;
}) {
	const { enabled, fmt } = useMoney();
	const { scale, suffix } = usePlanPeriod();
	const today = todayISO();
	const [base] = useState(() => stateOf(initial, defaults));
	const [s, setS] = useState(base);
	const set = <K extends keyof State>(k: K, v: State[K]) =>
		setS((p) => ({ ...p, [k]: v }));
	const [openRow, setOpenRow] = useState<RowKey | null>(
		initial ? null : "value",
	);
	const toggle = (k: RowKey) => setOpenRow((o) => (o === k ? null : k));
	const suggestions = useHoldingSuggestions();
	const { people, nameOf } = usePeople();
	const [addingPerson, setAddingPerson] = useState(false);

	const hadMonthly = initial?.expectedMonthlyInterest != null;
	const draft = draftOf(s, !!initial, hadMonthly);
	const dirty =
		JSON.stringify(draft) !==
		JSON.stringify(draftOf(base, !!initial, hadMonthly));
	const maturityOk =
		s.maturity === "" || (s.maturity != null && isISODate(s.maturity));
	const numbersOk = [s.value, s.ratePct, s.monthly].every(
		(v) => v === "" || Number.isFinite(Number(v)),
	);
	// An unfinished new person would leave the holding in the wrong name.
	const canSave = !!draft.name && maturityOk && numbersOk && !addingPerson;
	const hint = !draft.name
		? "Give it a name"
		: !maturityOk
			? "The maturity date isn't a real day"
			: !numbersOk
				? "One of the figures isn't a number"
				: addingPerson
					? "Add the person first, or cancel"
					: undefined;

	const ownerId = s.owner === ME ? undefined : s.owner;
	const clubbed =
		ownerId != null &&
		taxedAs(
			{ ...(initial ?? NO_HOLDING), ownerId, countsInPlan: s.counts },
			people,
		) === null;
	const accent = itemVar(itemColor(s.name, s.color));
	const multiCurrency = enabled.length > 1;
	const valueNum = s.value !== "" ? Number(s.value) : null;
	const matured =
		initial != null &&
		isMatured({ ...initial, maturityDate: s.maturity || undefined }, today);
	const daysLeft =
		s.maturity && isISODate(s.maturity) ? daysUntil(s.maturity, today) : null;

	const caption = [
		TYPE_LABEL[s.type],
		s.ratePct && Number.isFinite(Number(s.ratePct))
			? `${Number(s.ratePct)}% a year`
			: null,
		s.platform.trim() || null,
	]
		.filter(Boolean)
		.join(" · ");

	const stats =
		initial && monthly != null
			? [
					{
						label: s.cls === "income" ? "Pays" : "Returns",
						value: (
							<>
								{fmt(scale(monthly))}
								<span className="font-normal text-muted-foreground text-xs">
									{suffix}
								</span>
							</>
						),
						color: "var(--covered)",
					},
					{
						label: "Matures",
						value: matured
							? "Matured"
							: daysLeft == null
								? "—"
								: daysLeft <= 60
									? `in ${daysLeft}d`
									: daysLeft <= 730
										? `in ${Math.round(daysLeft / 30)} mo`
										: `in ${(daysLeft / 365).toFixed(1)} yr`,
						color:
							daysLeft != null && daysLeft <= 30
								? "var(--uncovered)"
								: undefined,
					},
					{
						label: "Covers",
						value:
							expenses && expenses > 0
								? `${Math.round((monthly / expenses) * 100)}% of bills`
								: "—",
					},
				]
			: null;

	return (
		<ItemSheet
			open={open}
			label={initial ? initial.name : "New holding"}
			accent={accent}
			dirty={dirty}
			canSave={canSave}
			saveLabel={initial ? "Save" : "Add holding"}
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
				placeholder={initial ? "Name" : "What is it? e.g. HDFC FD"}
				autoFocus={!initial}
				figure={
					valueNum != null && Number.isFinite(valueNum) ? (
						<MoneyNative amount={valueNum} code={s.currency} />
					) : (
						<span className="text-muted-foreground/50">—</span>
					)
				}
				caption={caption}
			/>

			{stats && <Stats items={stats} />}

			<Group title="Holding">
				<Row
					label="Value today"
					value={
						valueNum != null && Number.isFinite(valueNum) ? (
							<MoneyNative amount={valueNum} code={s.currency} />
						) : undefined
					}
					placeholder="Add"
					open={openRow === "value"}
					onToggle={() => toggle("value")}
					accent={accent}
				>
					<div className="flex gap-2">
						<Input
							type="text"
							inputMode="decimal"
							value={s.value}
							onChange={(e) => set("value", numeric(e.target.value))}
							placeholder="What it's worth now, not what you put in"
							aria-label="Value today"
							autoFocus={!!initial}
							enterKeyHint="done"
							className={`${FIELD} tnum flex-1`}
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
				<InputRow
					label="Rate, pre-tax"
					value={s.ratePct}
					onChange={(v) => set("ratePct", numeric(v))}
					placeholder="0"
					suffix="% / yr"
					inputMode="decimal"
				/>
				<Row
					label="Kind"
					value={s.cls === "income" ? "Pays income" : "Grows"}
					open={openRow === "kind"}
					onToggle={() => toggle("kind")}
					accent={accent}
				>
					<Segmented
						label="Kind"
						value={s.cls}
						onChange={(v) => set("cls", v)}
						options={[
							{ value: "income", label: "Pays income" },
							{ value: "growth", label: "Grows" },
						]}
						accent={accent}
					/>
				</Row>
				{s.cls === "income" && (
					<>
						<Row
							label="Payout"
							value={s.payout === "cash" ? "To the bank" : "Accrues"}
							open={openRow === "payout"}
							onToggle={() => toggle("payout")}
							accent={accent}
						>
							<Segmented
								label="Payout"
								value={s.payout}
								onChange={(v) => set("payout", v)}
								options={[
									{ value: "cash", label: "To the bank" },
									{ value: "accrue", label: "Accrues" },
								]}
								accent={accent}
							/>
						</Row>
						<InputRow
							label="Interest a month"
							value={s.monthly}
							onChange={(v) => set("monthly", numeric(v))}
							placeholder="from the rate"
							inputMode="decimal"
						/>
					</>
				)}
				<Row
					label="Matures"
					value={
						s.maturity
							? isISODate(s.maturity)
								? formatDate(s.maturity)
								: s.maturity
							: undefined
					}
					placeholder="No date"
					open={openRow === "maturity"}
					onToggle={() => toggle("maturity")}
					accent={accent}
				>
					<div className="flex gap-2">
						<DateInput
							value={s.maturity}
							onChange={(v) => set("maturity", v)}
							aria-label="Maturity date"
							className="flex-1"
							inputClassName={FIELD}
						/>
						{s.maturity !== "" && (
							<Button
								type="button"
								variant="ghost"
								onClick={() => set("maturity", "")}
								className="h-11 rounded-xl md:h-9"
							>
								Clear
							</Button>
						)}
					</div>
				</Row>
			</Group>

			<div className="flex flex-col gap-1.5">
				<Group title="Tax and ownership">
					<SelectRow
						label="In whose name"
						value={addingPerson ? ADD_PERSON : s.owner}
						onChange={(v) => {
							setAddingPerson(v === ADD_PERSON);
							if (v !== ADD_PERSON) set("owner", v);
						}}
						options={[
							{ value: ME, label: "Me" },
							...people.map((p) => ({ value: p.id, label: p.name })),
							// one who was removed is still this holding's owner until another is picked
							...(ownerId && !people.some((p) => p.id === ownerId)
								? [{ value: ownerId, label: nameOf(ownerId) ?? "…" }]
								: []),
							{ value: ADD_PERSON, label: "Add someone…" },
						]}
					/>
					{s.cls === "income" && (
						<SwitchRow
							label="Tax-free"
							note="Its interest isn't taxed, e.g. PPF"
							checked={s.taxFree}
							onChange={(v) => set("taxFree", v)}
							accent={accent}
						/>
					)}
					<SwitchRow
						label="Counts in my plan"
						note={
							s.counts
								? undefined
								: "Left out of your net worth, wealth and coverage"
						}
						checked={s.counts}
						onChange={(v) => set("counts", v)}
						accent={accent}
					/>
				</Group>
				{clubbed && (
					<p className="px-3 text-muted-foreground text-xs">
						{clubbingNote(people.find((p) => p.id === ownerId)?.relation)}
					</p>
				)}
				{addingPerson && (
					<PersonForm
						onSaved={(p) => {
							set("owner", p.id);
							setAddingPerson(false);
						}}
						onCancel={() => setAddingPerson(false)}
					/>
				)}
			</div>

			<Group title="Details">
				<SelectRow
					label="Type"
					value={s.type}
					onChange={(v) => set("type", v as InvestmentType)}
					options={INVESTMENT_TYPES.map((t) => ({
						value: t,
						label: TYPE_LABEL[t],
					}))}
				/>
				<Row
					label="Platform"
					value={s.platform.trim() || undefined}
					placeholder="Not set"
					open={openRow === "platform"}
					onToggle={() => toggle("platform")}
					accent={accent}
				>
					<Chips
						value={s.platform}
						onChange={(v) => set("platform", v)}
						options={suggestions.platforms.slice(0, 8)}
						accent={accent}
					/>
					<Input
						value={s.platform}
						onChange={(e) => set("platform", e.target.value)}
						placeholder="Or type it: Wint Wealth, SBI…"
						aria-label="Platform"
						enterKeyHint="done"
						className={FIELD}
					/>
				</Row>
				<Row
					label="Group"
					value={s.group.trim() || undefined}
					placeholder="On its own"
					open={openRow === "group"}
					onToggle={() => toggle("group")}
					accent={accent}
				>
					<p className="text-muted-foreground text-xs">
						Holdings sharing a group are listed together under one heading.
					</p>
					<Chips
						value={s.group}
						onChange={(v) => set("group", v)}
						options={suggestions.groups.slice(0, 8)}
						accent={accent}
					/>
					<Input
						value={s.group}
						onChange={(e) => set("group", e.target.value)}
						placeholder="Or type a new one: Bonds, FDs…"
						aria-label="Group"
						enterKeyHint="done"
						className={FIELD}
					/>
				</Row>
				<InputRow
					label="Note"
					value={s.notes}
					onChange={(v) => set("notes", v)}
					placeholder="e.g. 5 yr, quarterly payout"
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

			{onDelete && (
				<ArmedDelete
					onConfirm={onDelete}
					label="Delete holding"
					size="sm"
					className="h-12 w-full rounded-2xl border border-border text-destructive text-sm md:h-10"
				/>
			)}
		</ItemSheet>
	);
}
