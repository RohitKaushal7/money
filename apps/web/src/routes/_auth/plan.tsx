import {
	CATEGORIES,
	CATEGORY_BY_KEY,
	convert,
	daysUntil,
	estimatedPaid,
	formatDate,
	INVESTMENT_TYPES,
	type Investment,
	type InvestmentType,
	isExpired,
	isISODate,
	isMatured,
	monthlyAmount,
	nextPayment,
	type RecurringExpense,
	toISODate,
} from "@money/shared";
import { hasScheduledReminder } from "@money/shared/notifications";
import { Button } from "@money/ui/components/button";
import { Dialog, DialogContent } from "@money/ui/components/dialog";
import { Input } from "@money/ui/components/input";
import { Select } from "@money/ui/components/select";
import { useIsPhone } from "@money/ui/hooks/use-media-query";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
	AlertTriangle,
	Bell,
	BellOff,
	CalendarClock,
	Check,
	ChevronRight,
	ChevronsUpDown,
	Plus,
	X,
} from "lucide-react";
import {
	type FormEvent,
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { ArmedDelete } from "@/components/armed-delete";
import { DateInput } from "@/components/date-input";
import { CoverageHistory } from "@/components/plan/coverage-history";
import {
	SuggestInput,
	type Suggestion,
	suggestionsFrom,
} from "@/components/suggest-input";
import { TaxModeChip } from "@/components/tax-mode-chip";
import { MoneyNative, useMoney } from "@/lib/currency";
import { formatRate } from "@/lib/format";
import { haptics } from "@/lib/haptics";
import { useIsDesktop } from "@/lib/media";
import { usePlanPeriod } from "@/lib/period";
import { platformLabel, platformsOf } from "@/lib/platforms";
import { usePreference } from "@/lib/preferences";
import { reminderLabel } from "@/lib/reminder-label";
import { orpc } from "@/utils/orpc";

/** A search value that arrives as a string (typed URL) or a number (router-parsed `?expense=12`). */
const idParam = (v: unknown): string | undefined =>
	typeof v === "string" && v !== ""
		? v
		: typeof v === "number"
			? String(v)
			: undefined;

export const Route = createFileRoute("/_auth/plan")({
	// `?expense=<id>` / `?holding=<id>` come from notification pushes and the bell list: open that editor.
	validateSearch: (
		search: Record<string, unknown>,
	): { expense?: string; holding?: string } => ({
		expense: idParam(search.expense),
		holding: idParam(search.holding),
	}),
	component: PlanPage,
});

/** Recurring-expense categories, sourced from the single shared taxonomy so budgets stay aligned to spend. */
const EXPENSE_CATEGORY_OPTIONS = [
	{ value: "", label: "— none —" },
	...CATEGORIES.filter((c) => c.kind === "expense").map((c) => ({
		value: c.key,
		label: c.label,
	})),
];

type IncomeClass = "income" | "growth";
type Payout = "cash" | "accrue";
type ExpenseCadence = "monthly" | "quarterly" | "half_yearly" | "yearly";

interface InvestmentDraft {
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
}
interface RecurringDraft {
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
}

/** A holding as stored (pre-tax rate), plus its monthly return in the current tax mode. */
type Member = Investment & { monthly: number };

// mirrors @money/shared HoldingRollup (kept local to avoid importing server-only shapes)
interface Rollup {
	group: string | null;
	name: string;
	value: number;
	rate: number | null;
	monthly: number;
	share: number;
	incomeClass: IncomeClass;
	members: Member[];
	maturityDate?: string;
}
interface Tier {
	income: number;
	ratio: number | null;
}
interface Ladder {
	expenses: number;
	cash: Tier;
	fixed: Tier;
	total: Tier;
}

const TYPE_LABEL: Record<InvestmentType, string> = {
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
const EXPENSE_CADENCES: ExpenseCadence[] = [
	"monthly",
	"quarterly",
	"half_yearly",
	"yearly",
];
const CADENCE_LABEL: Record<string, string> = {
	monthly: "/mo",
	quarterly: "/qtr",
	half_yearly: "/6mo",
	yearly: "/yr",
};

const IN = "var(--covered)";
const OUT = "var(--uncovered)";
const tint = (c: string, pct: number) =>
	`color-mix(in oklab, ${c} ${pct}%, transparent)`;
const ratioStr = (r: number | null) => (r == null ? "—" : `${r.toFixed(2)}×`);
/** The "/mo" after a figure. 10px is fine beside a desktop number; on a phone nothing goes under 12px. */
const SUFFIX = "text-xs md:text-[0.6rem]";
/**
 * A list row's tap target on a phone. The row's padding moves from the `<li>` onto the button, so the whole
 * 56px row is the target rather than the 40px of text inside it.
 */
const PHONE_ROW =
	"max-md:min-h-14 max-md:py-2 max-md:transition-colors max-md:active:bg-secondary/40";

/** A save landed: the one buzz, then whatever the caller does next. The sheet closing is what it pairs with. */
const saved = (then: () => void) => () => {
	haptics.saved();
	then();
};

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
/** Today as YYYY-MM-DD (client clock) — drives the maturity countdown and the payment schedule. */
const todayISO = () => new Date().toISOString().slice(0, 10);

/**
 * How far off a payment is, in the roughest unit that still tells you what you need: days while it is
 * imminent, then months, then years. "in 3 months" is the answer to "do I need to think about this".
 */
function relativeDue(days: number): string {
	if (days <= 0) return "due today";
	if (days === 1) return "tomorrow";
	if (days <= 45) return `in ${days}d`;
	if (days <= 365) return `in ${Math.round(days / 30)} months`;
	const years = days / 365;
	return `in ${years < 2 ? years.toFixed(1) : Math.round(years)} years`;
}
/** A date (ISO or day-first DD/MM/YYYY) as a whole day-number (UTC), or null if absent/unparseable. */
function dayNum(iso?: string): number | null {
	const s = toISODate(iso);
	if (!s) return null;
	const t = Date.parse(s);
	return Number.isNaN(t) ? null : Math.floor(t / 86_400_000);
}

/**
 * The id whose editor is open, seeded from a deep link's `openId` (now or when it arrives later). Every way
 * out goes through `closeEditor`, which also tells the page to drop the link's search param.
 */
function useDeepLinkEditor(openId: string | undefined, onClosed: () => void) {
	const [editing, setEditing] = useState<string | null>(openId ?? null);
	useEffect(() => {
		if (openId) setEditing(openId);
	}, [openId]);
	const closeEditor = () => {
		setEditing(null);
		onClosed();
	};
	return [editing, setEditing, closeEditor] as const;
}

function PlanPage() {
	const qc = useQueryClient();
	const invalidate = () => qc.invalidateQueries();

	const money = useMoney();
	const desktop = useIsDesktop();
	const [tab, setTab] = usePreference("plan.tab");
	const ladder = useQuery(orpc.plan.ladder.queryOptions());
	const wealth = useQuery(orpc.plan.wealth.queryOptions());
	const recurring = useQuery(orpc.plan.recurring.queryOptions());
	const investments = useQuery(orpc.plan.investments.queryOptions());

	// Deep links (`/plan?expense=<id>`, `/plan?holding=<id>`): the columns own their editors, so the page
	// only decides who opens what once the data holding the id has loaded, and clears the param on close.
	const { expense, holding } = Route.useSearch();
	const navigate = Route.useNavigate();
	const clearLink = () => {
		if (expense || holding) navigate({ search: {}, replace: true });
	};
	const expenseFound =
		expense != null && (recurring.data ?? []).some((e) => e.id === expense);
	const holdingFound =
		holding != null && (investments.data ?? []).some((i) => i.id === holding);
	// a phone shows one column at a time — switch to the one the link points into
	useEffect(() => {
		if (expenseFound) setTab("outgoing");
	}, [expenseFound, setTab]);
	useEffect(() => {
		if (holdingFound) setTab("incoming");
	}, [holdingFound, setTab]);
	// A link to something deleted: nothing to open, and the stale param shouldn't linger.
	const expenseGone =
		expense != null && recurring.data != null && !expenseFound;
	const holdingGone =
		holding != null && investments.data != null && !holdingFound;
	useEffect(() => {
		if (expenseGone || holdingGone) navigate({ search: {}, replace: true });
	}, [expenseGone, holdingGone, navigate]);

	// recurring amounts can be foreign; compare/rank in INR so a €/$ sub isn't mis-sized. `today` is what
	// zeroes an ended expense, so the header totals match the coverage denominator the server computed.
	const today = todayISO();
	const monthlyInr = (e: RecurringExpense) =>
		convert(monthlyAmount(e, today), e.currency ?? "INR", "INR", money.rates);
	const rollups = (wealth.data?.rollups ?? []) as Rollup[];
	const recs = [...(recurring.data ?? [])].sort(
		(a, b) => monthlyInr(b) - monthlyInr(a),
	);
	const maxIn = Math.max(1, ...rollups.map((r) => r.monthly));
	const maxOut = Math.max(1, ...recs.map(monthlyInr));
	const totalIn = rollups.reduce((s, r) => s + r.monthly, 0);
	const totalOut = recs.reduce((s, e) => s + monthlyInr(e), 0);
	// A holding opens from its rollup row; one only in the maturity banner (matured) opens from there.
	// Decided once, only when both queries the answer depends on have landed, and then kept for this link —
	// otherwise investments arriving first would open the banner's editor and the rollup's would follow.
	const holdingOwner = useRef<{
		id: string;
		owner: "incoming" | "banner";
	} | null>(null);
	if (holding == null) holdingOwner.current = null;
	else if (
		holdingFound &&
		wealth.data != null &&
		holdingOwner.current?.id !== holding
	) {
		holdingOwner.current = {
			id: holding,
			owner: rollups.some((r) => r.members.some((m) => m.id === holding))
				? "incoming"
				: "banner",
		};
	}
	const latched = holdingOwner.current;
	const owner =
		latched != null && latched.id === holding ? latched.owner : null;

	return (
		<main className="h-full overflow-y-auto">
			{/* On a phone the top bar already sits above this, so the page starts close under it and the
			    sections sit tighter: the coverage number and the first rows of the list fit the first screen. */}
			<div className="mx-auto flex max-w-5xl flex-col gap-5 px-4 pt-3 pb-8 sm:px-8 sm:py-14 md:gap-8">
				<header className="flex flex-col gap-1">
					<h1 className="font-display font-medium text-3xl tracking-tight">
						Plan
					</h1>
					{/* Two lines of explanation the owner has read before; on a phone they push the list down. */}
					<p className="text-muted-foreground max-md:hidden">
						Passive income you expect vs the recurring life it has to cover —
						laddered from cash-in-hand up to total return.
					</p>
				</header>

				{/* On a phone these two collapse to a single summary line each, so the lists — the thing you
				    actually came to read — are on screen without scrolling past context you already know. */}
				<LadderCard
					ladder={ladder.data as Ladder | undefined}
					collapsible={!desktop}
				/>

				{/* The trend chart is a desktop affordance: a 12-month dual-axis plot squeezed into 375px is
				    unreadable, and it is the heaviest thing on the page. Branching here rather than hiding it
				    with CSS means the phone never fetches the history or mounts recharts at all. */}
				{desktop && <CoverageHistory />}

				<MaturityAlerts
					collapsible={!desktop}
					onDone={invalidate}
					openId={owner === "banner" ? holding : undefined}
					onClosed={clearLink}
				/>

				{!desktop && (
					<ColumnTabs
						tab={tab}
						onChange={setTab}
						totalIn={totalIn}
						totalOut={totalOut}
					/>
				)}

				<div className="grid grid-cols-1 gap-x-10 gap-y-8 md:grid-cols-2">
					{(desktop || tab === "incoming") && (
						<IncomingColumn
							rollups={rollups}
							max={maxIn}
							total={totalIn}
							desktop={desktop}
							onDone={invalidate}
							openId={owner === "incoming" ? holding : undefined}
							onClosed={clearLink}
						/>
					)}
					{(desktop || tab === "outgoing") && (
						<OutgoingColumn
							rows={recs}
							max={maxOut}
							total={totalOut}
							desktop={desktop}
							onDone={invalidate}
							openId={expenseFound ? expense : undefined}
							onClosed={clearLink}
						/>
					)}
				</div>
			</div>
		</main>
	);
}

// ── period + mobile tabs ──────────────────────────────────────────────────────────────────────────────
/**
 * The running total for one side, which doubles as the period switch: tapping it cycles
 * weekly → monthly → yearly and rescales every amount on the page with it.
 */
function TotalButton({
	total,
	tone,
	side,
}: {
	total: number;
	tone: string;
	side: "in" | "out";
}) {
	const { fmt } = useMoney();
	const { scale, suffix, label, cycle } = usePlanPeriod();
	return (
		<button
			type="button"
			onClick={cycle}
			title={`${label} total — tap to change period`}
			aria-label={`${label} ${side === "in" ? "incoming" : "outgoing"} total. Tap to change period.`}
			className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-0.5 transition-colors hover:bg-secondary ${
				side === "out" ? "flex-row-reverse" : ""
			}`}
		>
			<span
				className="tnum font-display font-medium text-lg"
				style={{ color: tone }}
			>
				{fmt(scale(total))}
				<span className={`${SUFFIX} text-muted-foreground`}> {suffix}</span>
			</span>
			<ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
		</button>
	);
}

/**
 * Narrow screens get one column at a time. Two columns of bars on a phone leaves each ~150px wide, which is
 * too little for a name, an amount and a proportional bar — so the two become tabs, and the totals ride in
 * the tab labels so both sides stay visible even though only one list is.
 */
function ColumnTabs({
	tab,
	onChange,
	totalIn,
	totalOut,
}: {
	tab: "incoming" | "outgoing";
	onChange: (t: "incoming" | "outgoing") => void;
	totalIn: number;
	totalOut: number;
}) {
	const { fmt } = useMoney();
	const { scale, suffix, label, cycle } = usePlanPeriod();

	const item = (id: "incoming" | "outgoing", text: string, total: number) => {
		const active = tab === id;
		const tone = id === "incoming" ? IN : OUT;
		return (
			<button
				type="button"
				onClick={() => {
					if (!active) haptics.selected();
					onChange(id);
				}}
				aria-pressed={active}
				className="pressable flex flex-1 cursor-pointer flex-col gap-0.5 rounded-md px-3 py-2 text-left transition-colors"
				style={active ? { background: tint(tone, 12) } : undefined}
			>
				<span className="flex items-center gap-1.5">
					<span
						className="size-1.5 shrink-0 rounded-full"
						style={{ backgroundColor: tone, opacity: active ? 1 : 0.4 }}
					/>
					<span
						className={`text-xs ${active ? "text-foreground" : "text-muted-foreground"}`}
					>
						{text}
					</span>
				</span>
				<span
					className="tnum font-display font-medium"
					style={{ color: tone, opacity: active ? 1 : 0.55 }}
				>
					{fmt(scale(total))}
				</span>
			</button>
		);
	};

	return (
		<div className="flex items-stretch gap-2">
			<div className="flex flex-1 gap-1 rounded-lg border border-border p-1">
				{item("incoming", "Incoming", totalIn)}
				{item("outgoing", "Outgoing", totalOut)}
			</div>
			<button
				type="button"
				onClick={cycle}
				title={`${label} — tap to change period`}
				aria-label={`Showing ${label} amounts. Tap to change period.`}
				className="pressable flex min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg border border-border px-3 text-muted-foreground text-sm transition-colors hover:bg-secondary hover:text-foreground"
			>
				<span className="tnum">{suffix}</span>
				<ChevronsUpDown className="size-3.5" />
			</button>
		</div>
	);
}

// ── coverage ladder ───────────────────────────────────────────────────────────────────────────────────
function LadderCard({
	ladder,
	collapsible,
}: {
	ladder: Ladder | undefined;
	collapsible: boolean;
}) {
	const { fmt } = useMoney();
	const { scale, suffix } = usePlanPeriod();
	const [open, setOpen] = useState(false);
	const total = ladder?.total.ratio ?? null;
	const free = total != null && total >= 1;
	const accent = free ? IN : OUT;
	const tiers = [
		{ key: "cash", label: "Cash in hand", t: ladder?.cash },
		{ key: "fixed", label: "+ Fixed income", t: ladder?.fixed },
		{ key: "total", label: "+ Total return", t: ladder?.total },
	];
	// The ratio is period-invariant — it is one flow over another — so only the ₹ figures rescale.
	const expenses = (
		<>
			{fmt(scale(ladder?.expenses ?? 0))}
			<span className={`${SUFFIX} text-muted-foreground`}> {suffix}</span>
		</>
	);
	return (
		<section className="flex flex-col gap-4 rounded-2xl border border-border bg-card/40 px-4 py-4 sm:gap-5 sm:px-6 sm:py-6">
			{/* The chip is a button, so it sits beside the collapse toggle rather than inside it. */}
			<div className="flex items-end justify-between gap-3">
				<div className="min-w-0">
					{/* A letter-spaced 10px eyebrow is an editorial touch on a desktop and unreadable on a phone. */}
					<p className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground max-md:mb-1 md:text-[0.65rem] md:uppercase md:tracking-[0.2em]">
						Coverage
						<TaxModeChip />
					</p>
					<p
						className={`tnum font-display font-medium leading-none ${collapsible ? "text-4xl" : "pointer-events-none text-5xl"}`}
						style={{ color: accent }}
					>
						{ratioStr(total)}
					</p>
				</div>
				{collapsible ? (
					<button
						type="button"
						onClick={() => setOpen((o) => !o)}
						aria-expanded={open}
						aria-label={`${open ? "Hide" : "Show"} the coverage ladder`}
						className="flex cursor-pointer items-center gap-1 text-right"
					>
						<span>
							<span
								className="tnum block font-display font-medium text-xl"
								style={{ color: OUT }}
							>
								{expenses}
							</span>
							<span className="block text-muted-foreground text-xs">
								recurring
							</span>
						</span>
						<ChevronRight
							className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
						/>
					</button>
				) : (
					<div className="text-right">
						<p
							className="tnum font-display font-medium text-xl"
							style={{ color: OUT }}
						>
							{expenses}
						</p>
						<p className="text-muted-foreground text-xs">recurring</p>
					</div>
				)}
			</div>
			<div
				className={`flex-col gap-2.5 ${collapsible && !open ? "hidden" : "flex"}`}
			>
				{tiers.map(({ key, label, t }) => {
					const r = t?.ratio ?? 0;
					// Label, bar, ratio and income side by side leave the bar ~20px wide at 360px, so on a phone
					// the figures share the label's line and the bar takes the full width underneath.
					return (
						<div
							key={key}
							className="flex items-center gap-3 max-md:flex-wrap max-md:gap-y-1.5"
						>
							<span className="w-28 shrink-0 text-muted-foreground text-xs max-md:w-auto max-md:flex-1 max-md:text-sm">
								{label}
							</span>
							<div className="relative h-5 flex-1 overflow-hidden rounded bg-muted/60 max-md:order-last max-md:h-2.5 max-md:basis-full max-md:rounded-full">
								<div
									className="h-full rounded transition-[width] duration-500"
									style={{
										width: `${Math.min(100, r * 100)}%`,
										background: tint(IN, key === "total" ? 55 : 30),
									}}
								/>
								{/* 1.0× marker */}
								<div className="absolute inset-y-0 right-0 w-px bg-foreground/30" />
							</div>
							<span
								className="tnum w-14 shrink-0 text-right font-medium text-sm"
								style={{ color: IN }}
							>
								{ratioStr(t?.ratio ?? null)}
							</span>
							<span className="tnum w-20 shrink-0 text-right text-muted-foreground text-xs max-md:w-auto max-md:min-w-16">
								{fmt(scale(t?.income ?? 0))}
							</span>
						</div>
					);
				})}
			</div>
			<p
				className={`text-muted-foreground text-xs ${collapsible && !open ? "hidden" : ""}`}
			>
				The right edge is <span className="text-foreground/70">1.0×</span> —
				passive income fully covers recurring expenses. Cash ⊆ fixed-income ⊆
				total return.
			</p>
		</section>
	);
}

// ── maturity indicators ───────────────────────────────────────────────────────────────────────────────
/**
 * A tiny inline maturity gauge (thin bar + days-left) for a live holding, shown in its card. Fills as the
 * holding approaches maturity — elapsed-of-term when a start date exists, else across a 1-year horizon.
 * Renders nothing for holdings without a (parseable) maturity date.
 */
function MaturityMini({ inv }: { inv: Investment | undefined }) {
	if (!inv?.maturityDate) return null;
	const mNum = dayNum(inv.maturityDate);
	if (mNum == null) return null;
	const tNum = dayNum(todayISO()) ?? 0;
	const sNum = dayNum(inv.startDate);
	const daysLeft = mNum - tNum;
	const fill =
		daysLeft <= 0
			? 1
			: sNum != null && mNum > sNum
				? clamp01((tNum - sNum) / (mNum - sNum))
				: clamp01(1 - daysLeft / 365);
	const urgent = daysLeft <= 30;
	const label =
		daysLeft <= 0
			? "due"
			: daysLeft <= 60
				? `${daysLeft}d`
				: daysLeft <= 365
					? `~${Math.round(daysLeft / 30)}mo`
					: `~${(daysLeft / 365).toFixed(1)}yr`;
	return (
		<span className="inline-flex items-center gap-1.5 align-middle">
			<span className="relative inline-block h-1 w-12 overflow-hidden rounded-full bg-muted/60">
				<span
					className="absolute inset-y-0 left-0 rounded-full"
					style={{
						width: `${fill * 100}%`,
						background: urgent ? OUT : tint("var(--foreground)", 30),
					}}
				/>
			</span>
			<span className="tnum" style={urgent ? { color: OUT } : undefined}>
				{label}
			</span>
		</span>
	);
}

/** Days from today until a holding's maturity, or null if it has no (parseable) maturity date. */
function daysToMaturity(inv: Investment, today: string): number | null {
	const mNum = dayNum(inv.maturityDate);
	return mNum == null ? null : mNum - (dayNum(today) ?? 0);
}

/**
 * Alerts strip for holdings that need attention: matured ones (already dropped from the live ladder) with
 * Update / Delete, plus a heads-up list of anything expiring within 30 days below a divider. Renders
 * nothing when both lists are empty.
 */
function MaturityAlerts({
	collapsible,
	onDone,
	openId,
	onClosed,
}: {
	collapsible: boolean;
	onDone: () => void;
	/** a deep link asking for this holding's editor */
	openId?: string;
	onClosed: () => void;
}) {
	const money = useMoney();
	const invs = useQuery(orpc.plan.investments.queryOptions());
	const [editing, setEditing, closeEditor] = useDeepLinkEditor(
		openId,
		onClosed,
	);
	const [open, setOpen] = useState(false);
	const update = useMutation({
		...orpc.plan.updateInvestment.mutationOptions(),
		onSuccess: saved(onDone),
	});
	const del = useMutation({
		...orpc.plan.deleteInvestment.mutationOptions(),
		onSuccess: onDone,
	});
	const valueInr = (inv: Investment) =>
		money.fmt(
			convert(
				inv.currentValue ?? inv.principal ?? 0,
				inv.currency ?? "INR",
				"INR",
				money.rates,
			),
		);

	const today = todayISO();
	const all = invs.data ?? [];
	const matured = all.filter((inv) => isMatured(inv, today));
	const soon = all
		.filter((inv) => {
			if (isMatured(inv, today)) return false;
			const d = daysToMaturity(inv, today);
			return d != null && d > 0 && d <= 30;
		})
		.map((inv) => ({ inv, days: daysToMaturity(inv, today) ?? 0 }))
		.sort((a, b) => a.days - b.days);

	if (matured.length === 0 && soon.length === 0) return null;

	const editingInv = all.find((i) => i.id === editing);

	// The heading already *is* the summary — "2 investments matured — take action" says everything the
	// collapsed state needs to, so collapsing here costs no information, only the rows you'd act on.
	const heading =
		matured.length > 0
			? `${matured.length} investment${matured.length === 1 ? "" : "s"} matured — take action`
			: `${soon.length} investment${soon.length === 1 ? "" : "s"} expiring within 30 days`;
	// One display utility per element, never `flex hidden` — which of the two wins is a stylesheet-order
	// detail, not something the class list decides.
	const collapsed = collapsible && !open;

	return (
		<section
			className="flex flex-col gap-2 rounded-xl border px-4 py-4 sm:px-5"
			style={{ borderColor: tint(OUT, 35), background: tint(OUT, 7) }}
		>
			{collapsible ? (
				<button
					type="button"
					onClick={() => setOpen((o) => !o)}
					aria-expanded={open}
					aria-label={`${open ? "Hide" : "Show"} the holdings needing attention`}
					className="-my-2 flex min-h-11 cursor-pointer items-center gap-2 text-left"
				>
					<AlertTriangle className="size-4 shrink-0" style={{ color: OUT }} />
					<h2 className="flex-1 font-medium text-sm" style={{ color: OUT }}>
						{heading}
					</h2>
					<ChevronRight
						className={`size-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
						style={{ color: OUT }}
					/>
				</button>
			) : (
				<div className="flex items-center gap-2">
					<AlertTriangle className="size-4 shrink-0" style={{ color: OUT }} />
					<h2 className="font-medium text-sm" style={{ color: OUT }}>
						{heading}
					</h2>
				</div>
			)}

			{matured.length > 0 && (
				<ul
					className={`${collapsed ? "hidden" : "flex"} flex-col divide-y divide-border/50`}
				>
					{matured.map((inv) => {
						const text = (
							<div className="min-w-0 flex-1">
								<p className="truncate font-medium text-sm">{inv.name}</p>
								<p className="text-muted-foreground text-xs">
									{inv.maturityDate
										? `matured ${formatDate(inv.maturityDate)} · `
										: ""}
									{valueInr(inv)}
								</p>
							</div>
						);
						// On a phone the whole row opens the editor, which holds Update and Delete both, rather
						// than two small buttons squeezed in beside the name.
						return collapsible ? (
							<li key={inv.id}>
								<AlertRow
									label={`Update ${inv.name}`}
									onClick={() => setEditing(inv.id)}
								>
									{text}
									<span className="text-muted-foreground text-sm">Update</span>
								</AlertRow>
							</li>
						) : (
							<li key={inv.id} className="flex items-center gap-3 py-2">
								{text}
								<button
									type="button"
									onClick={() => setEditing(inv.id)}
									className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-secondary"
								>
									Update
								</button>
								<ArmedDelete
									onConfirm={() => del.mutate({ id: Number(inv.id) })}
									title={`Delete ${inv.name}`}
								/>
							</li>
						);
					})}
				</ul>
			)}

			{soon.length > 0 && (
				<>
					{matured.length > 0 && (
						<div
							className={`${collapsed ? "hidden" : "flex"} mt-1 items-center gap-2 border-border/60 border-t pt-2`}
						>
							<span className="text-muted-foreground text-xs md:text-[0.7rem] md:uppercase md:tracking-wider">
								Expiring within 30 days
							</span>
						</div>
					)}
					<ul
						className={`${collapsed ? "hidden" : "flex"} flex-col divide-y divide-border/50`}
					>
						{soon.map(({ inv, days }) => {
							const content = (
								<>
									<div className="min-w-0 flex-1">
										<p className="truncate text-sm">{inv.name}</p>
										<p className="tnum text-muted-foreground text-xs">
											{valueInr(inv)}
										</p>
									</div>
									<span className="tnum text-xs" style={{ color: OUT }}>
										{days}d
									</span>
								</>
							);
							return collapsible ? (
								<li key={inv.id}>
									<AlertRow
										label={`Edit ${inv.name}`}
										onClick={() => setEditing(inv.id)}
									>
										{content}
									</AlertRow>
								</li>
							) : (
								<li key={inv.id} className="flex items-center gap-3 py-1.5">
									{content}
								</li>
							);
						})}
					</ul>
				</>
			)}

			<EditorDialog
				open={editingInv != null}
				onOpenChange={(o) => !o && closeEditor()}
				tone={IN}
				title={editingInv?.name ?? "Update holding"}
			>
				{editingInv && (
					<InvestmentForm
						key={editingInv.id}
						initial={editingInv}
						pending={update.isPending}
						submitLabel="Save"
						onCancel={() => closeEditor()}
						onDelete={() => {
							del.mutate({ id: Number(editingInv.id) });
							closeEditor();
						}}
						onSubmit={(d) => {
							update.mutate({ id: Number(editingInv.id), ...d });
							closeEditor();
						}}
					/>
				)}
			</EditorDialog>
		</section>
	);
}

/** A phone row in the maturity strip: the whole row is one tap target into the holding's editor. */
function AlertRow({
	label,
	onClick,
	children,
}: {
	label: string;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-label={label}
			className="flex min-h-14 w-full cursor-pointer items-center gap-3 py-2 text-left transition-colors active:bg-secondary/40"
		>
			{children}
			<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
		</button>
	);
}

// ── Incoming (grouped investments) ────────────────────────────────────────────────────────────────────
function IncomingColumn({
	rollups,
	max,
	total,
	desktop,
	onDone,
	openId,
	onClosed,
}: {
	rollups: Rollup[];
	max: number;
	total: number;
	/** md and up: both columns are on screen together. */
	desktop: boolean;
	onDone: () => void;
	/** a deep link asking for this holding's editor */
	openId?: string;
	onClosed: () => void;
}) {
	const [editing, setEditing, closeEditor] = useDeepLinkEditor(
		openId,
		onClosed,
	);
	const [adding, setAdding] = useState(false);
	const add = useMutation({
		...orpc.plan.addInvestment.mutationOptions(),
		onSuccess: saved(onDone),
	});
	const update = useMutation({
		...orpc.plan.updateInvestment.mutationOptions(),
		onSuccess: saved(onDone),
	});
	const del = useMutation({
		...orpc.plan.deleteInvestment.mutationOptions(),
		onSuccess: onDone,
	});

	// The editor is seeded from the holding *as stored*, never from a rollup member: rollups are INR-converted
	// views, so seeding from one would save converted figures back over the real ones.
	const stored = useQuery(orpc.plan.investments.queryOptions());
	const editingInv = (stored.data ?? []).find((i) => i.id === editing);

	return (
		<section className="flex flex-col">
			{desktop ? (
				<ColHeader tone={IN} label="Incoming" total={total} />
			) : (
				<PhoneListBar
					caption={countLabel(
						rollups.reduce((n, r) => n + r.members.length, 0),
						"holding",
					)}
					addLabel="Add holding"
					onAdd={() => setAdding(true)}
				/>
			)}
			<ul className="flex flex-col">
				{rollups.length === 0 && <Empty>No holdings yet.</Empty>}
				{rollups.map((r) =>
					r.group ? (
						<GroupRow
							key={`g:${r.group}`}
							rollup={r}
							pct={(r.monthly / max) * 100}
							setEditing={setEditing}
						/>
					) : (
						<StandaloneRow
							key={r.members[0]?.id ?? r.name}
							rollup={r}
							pct={(r.monthly / max) * 100}
							onEdit={() => setEditing(r.members[0]?.id ?? null)}
						/>
					),
				)}
			</ul>
			{desktop && (
				<AddButton onClick={() => setAdding(true)}>Add holding</AddButton>
			)}

			<EditorDialog
				open={adding}
				onOpenChange={setAdding}
				tone={IN}
				title="New holding"
			>
				<InvestmentForm
					pending={add.isPending}
					submitLabel="Add"
					onCancel={() => setAdding(false)}
					onSubmit={(d) => {
						add.mutate(d);
						setAdding(false);
					}}
				/>
			</EditorDialog>

			<EditorDialog
				open={editingInv != null}
				onOpenChange={(o) => !o && closeEditor()}
				tone={IN}
				title={editingInv?.name ?? "Edit holding"}
			>
				{editingInv && (
					<InvestmentForm
						key={editingInv.id}
						initial={editingInv}
						pending={update.isPending}
						submitLabel="Save"
						onCancel={() => closeEditor()}
						onDelete={() => {
							del.mutate({ id: Number(editingInv.id) });
							closeEditor();
						}}
						onSubmit={(d) => {
							update.mutate({ id: Number(editingInv.id), ...d });
							closeEditor();
						}}
					/>
				)}
			</EditorDialog>
		</section>
	);
}

function StandaloneRow({
	rollup,
	pct,
	onEdit,
}: {
	rollup: Rollup;
	pct: number;
	onEdit: () => void;
}) {
	return (
		<li className="relative flex items-center gap-3 border-border border-b py-2.5 transition-colors hover:bg-secondary/20 max-md:py-0">
			<Depth pct={pct} side="right" tone={IN} />
			{/* The whole tile opens the editor, which is where both edit and delete live. Hover-revealed
			    icons used to sit here, but `group-hover` is gated behind `@media (hover: hover)`: on a phone
			    they never appeared, yet `opacity: 0` still takes taps — an invisible delete on every row. */}
			<button
				type="button"
				onClick={onEdit}
				aria-label={`Edit ${rollup.name}`}
				className={`relative flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left ${PHONE_ROW}`}
			>
				<span className="min-w-0 flex-1">
					<span className="block truncate font-medium">{rollup.name}</span>
					<span className="flex items-center gap-2 text-muted-foreground text-xs">
						<span className="truncate">
							{rollup.incomeClass === "growth" ? "growth" : "income"}
							{rollup.rate != null ? ` · ${formatRate(rollup.rate)}` : ""}
							{withPlatform(
								platformLabel(platformsOf(rollup.members), rollup.name),
							)}
						</span>
						<MaturityMini inv={rollup.members[0]} />
					</span>
				</span>
				<Amount value={rollup.value} monthly={rollup.monthly} />
			</button>
		</li>
	);
}

function GroupRow({
	rollup,
	pct,
	setEditing,
}: {
	rollup: Rollup;
	pct: number;
	setEditing: (id: string | null) => void;
}) {
	const [open, setOpen] = useState(false);
	const platforms = platformsOf(rollup.members);
	return (
		<li className="border-border border-b">
			<div className="relative flex items-center gap-3 py-2.5 transition-colors hover:bg-secondary/20 max-md:py-0">
				<Depth pct={pct} side="right" tone={IN} />
				{/* On a phone the toggle's hit area is stretched over the whole row, amount included, so the
				    row expands wherever it is tapped. */}
				<button
					type="button"
					onClick={() => setOpen((o) => !o)}
					aria-expanded={open}
					className={`relative flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left max-md:static max-md:after:absolute max-md:after:inset-0 max-md:*:relative ${PHONE_ROW}`}
				>
					<ChevronRight
						className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
					/>
					<span className="min-w-0">
						<span className="block truncate font-medium">{rollup.name}</span>
						<span className="block truncate text-muted-foreground text-xs">
							{rollup.members.length} holdings
							{rollup.rate != null ? ` · ${formatRate(rollup.rate)} wtd` : ""}
							{withPlatform(platformLabel(platforms, rollup.name))}
						</span>
					</span>
				</button>
				<Amount value={rollup.value} monthly={rollup.monthly} />
			</div>
			{open && (
				<ul className="mb-2 flex flex-col gap-px border-border border-l pl-3 max-md:ml-2">
					{rollup.members.map((m) => (
						<MemberRow
							key={m.id}
							inv={m}
							showPlatform={platforms.length > 1}
							onEdit={() => setEditing(m.id)}
						/>
					))}
				</ul>
			)}
		</li>
	);
}

function MemberRow({
	inv,
	showPlatform,
	onEdit,
}: {
	inv: Member;
	/** only where the group mixes platforms — otherwise the group's own line already says it */
	showPlatform: boolean;
	onEdit: () => void;
}) {
	const { fmt } = useMoney();
	const { scale, suffix } = usePlanPeriod();
	const monthly = inv.monthly;
	return (
		<li className="flex items-center gap-3 py-1.5 transition-colors hover:bg-secondary/20 max-md:py-0">
			<button
				type="button"
				onClick={onEdit}
				aria-label={`Edit ${inv.name}`}
				className={`flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left ${PHONE_ROW}`}
			>
				<span className="block min-w-0 flex-1">
					<span className="block truncate text-sm">{inv.name}</span>
					<span className="flex items-center gap-2 text-muted-foreground text-xs">
						<span className="max-md:truncate">
							{fmt(inv.currentValue ?? 0)}
							{inv.annualRate != null ? ` · ${formatRate(inv.annualRate)}` : ""}
							{showPlatform ? withPlatform(inv.platform) : ""}
						</span>
						<MaturityMini inv={inv} />
					</span>
				</span>
				<span
					className="tnum shrink-0 whitespace-nowrap text-sm"
					style={{ color: IN }}
				>
					{fmt(scale(monthly))}
					<span className={`${SUFFIX} text-muted-foreground`}>{suffix}</span>
				</span>
			</button>
		</li>
	);
}

/** ` · Wint Wealth`, appended to a row's subtitle; nothing when there is no platform to name. */
const withPlatform = (label: string | null | undefined) =>
	label ? ` · ${label}` : "";

/** Spans rather than divs: this renders inside a row's button, which only accepts phrasing content. */
function Amount({ value, monthly }: { value: number; monthly: number }) {
	const { fmt } = useMoney();
	const { scale, suffix } = usePlanPeriod();
	return (
		<span className="relative block shrink-0 whitespace-nowrap text-right max-md:pointer-events-none">
			<span className="tnum block font-medium" style={{ color: IN }}>
				{fmt(scale(monthly))}
				<span className={`${SUFFIX} text-muted-foreground`}> {suffix}</span>
			</span>
			{/* The corpus is a stock, not a flow — it is the same ₹18L whichever period you read the yield in. */}
			<span className="tnum block text-muted-foreground text-xs">
				{fmt(value)}
			</span>
		</span>
	);
}

// ── Outgoing (recurring expenses) ─────────────────────────────────────────────────────────────────────
function OutgoingColumn({
	rows,
	max,
	total,
	desktop,
	onDone,
	openId,
	onClosed,
}: {
	rows: RecurringExpense[];
	max: number;
	total: number;
	/** md and up: both columns are on screen together. */
	desktop: boolean;
	onDone: () => void;
	/** a deep link asking for this expense's editor */
	openId?: string;
	onClosed: () => void;
}) {
	const { rates } = useMoney();
	const [editing, setEditing, closeEditor] = useDeepLinkEditor(
		openId,
		onClosed,
	);
	// The row bell mirrors what the daily run would actually push; no bells until prefs have loaded.
	const prefs = useQuery(orpc.notifications.prefs.queryOptions()).data;
	const reminderDays = prefs?.kinds.subscription_due.days ?? 0;
	const remindersOn =
		prefs?.enabled === true && prefs.kinds.subscription_due.enabled;
	const [adding, setAdding] = useState(false);
	const [bySchedule, setBySchedule] = usePreference("plan.bySchedule");
	const today = todayISO();
	const add = useMutation({
		...orpc.plan.addRecurring.mutationOptions(),
		onSuccess: saved(onDone),
	});
	const update = useMutation({
		...orpc.plan.updateRecurring.mutationOptions(),
		onSuccess: saved(onDone),
	});
	const del = useMutation({
		...orpc.plan.deleteRecurring.mutationOptions(),
		onSuccess: onDone,
	});

	// One toggle does both jobs: it reveals the dates and it reorders by them. Undated expenses have no
	// place on a timeline, so they fall to the bottom rather than being dropped or pretending to be due.
	const ordered = bySchedule
		? [...rows].sort((a, b) => {
				const da = nextPayment(a, today);
				const db = nextPayment(b, today);
				if (da && db) return da < db ? -1 : da > db ? 1 : 0;
				return da ? -1 : db ? 1 : 0;
			})
		: rows;

	const editingExp = rows.find((e) => e.id === editing);

	return (
		<section className="flex flex-col">
			{desktop ? (
				<>
					<ColHeader tone={OUT} label="Outgoing" total={total} side="right" />
					<ScheduleToggle on={bySchedule} onChange={setBySchedule} />
				</>
			) : (
				<PhoneListBar
					caption={countLabel(rows.length, "expense")}
					addLabel="Add recurring expense"
					onAdd={() => setAdding(true)}
				>
					<ScheduleToggle on={bySchedule} onChange={setBySchedule} phone />
				</PhoneListBar>
			)}
			<ul className="flex flex-col">
				{rows.length === 0 && <Empty>No recurring expenses yet.</Empty>}
				{ordered.map((exp) => (
					<OutgoingRow
						key={exp.id}
						exp={exp}
						pct={
							(convert(
								monthlyAmount(exp, today),
								exp.currency ?? "INR",
								"INR",
								rates,
							) /
								max) *
							100
						}
						mirrored={desktop}
						showSchedule={bySchedule}
						today={today}
						reminderOn={remindersOn && hasScheduledReminder(exp, today)}
						reminderDays={reminderDays}
						onEdit={() => setEditing(exp.id)}
					/>
				))}
			</ul>
			{desktop && (
				<AddButton onClick={() => setAdding(true)}>
					Add recurring expense
				</AddButton>
			)}

			<EditorDialog
				open={adding}
				onOpenChange={setAdding}
				tone={OUT}
				title="New recurring expense"
			>
				<ExpenseForm
					pending={add.isPending}
					submitLabel="Add"
					onCancel={() => setAdding(false)}
					onSubmit={(d) => {
						add.mutate(d);
						setAdding(false);
					}}
				/>
			</EditorDialog>

			<EditorDialog
				open={editingExp != null}
				onOpenChange={(o) => !o && closeEditor()}
				tone={OUT}
				title={editingExp?.name ?? "Edit expense"}
			>
				{editingExp && (
					<ExpenseForm
						// Remount per expense so the fields reset — a dialog reused across rows would otherwise
						// keep the previous row's state.
						key={editingExp.id}
						initial={editingExp}
						pending={update.isPending}
						submitLabel="Save"
						onCancel={() => closeEditor()}
						onDelete={() => {
							del.mutate({ id: Number(editingExp.id) });
							closeEditor();
						}}
						onSubmit={(d) => {
							update.mutate({ id: Number(editingExp.id), ...d });
							closeEditor();
						}}
					/>
				)}
			</EditorDialog>
		</section>
	);
}

/**
 * Reveals each expense's next payment and reorders the list by it. Off, the list is back to biggest-first,
 * which is the right default for "what is this costing me" — the schedule matters only when the question
 * is "what is about to leave".
 *
 * It sits above the list rather than in the column header because on a phone that header isn't rendered
 * (the tab bar stands in for it), and a control mounted there would be unreachable.
 */
function ScheduleToggle({
	on,
	onChange,
	phone,
}: {
	on: boolean;
	onChange: (v: boolean) => void;
	/** a 44px pill in the phone list bar, rather than a small chip on its own line */
	phone?: boolean;
}) {
	const button = (
		<button
			type="button"
			onClick={() => onChange(!on)}
			aria-pressed={on}
			className={
				phone
					? "pressable flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border px-3.5 text-sm transition-colors"
					: "flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-secondary"
			}
			style={
				on
					? {
							color: OUT,
							background: tint(OUT, 10),
							borderColor: phone ? tint(OUT, 35) : undefined,
						}
					: undefined
			}
		>
			<CalendarClock className={phone ? "size-4" : "size-3.5"} />
			Next payment
		</button>
	);
	return phone ? (
		button
	) : (
		<div className="flex justify-end py-1.5">{button}</div>
	);
}

function OutgoingRow({
	exp,
	pct,
	mirrored,
	showSchedule,
	today,
	reminderOn,
	reminderDays,
	onEdit,
}: {
	exp: RecurringExpense;
	pct: number;
	/** Amounts on the *left*, growing inward — the order-book look, which only reads as one when the
	 *  incoming column is beside it. One column at a time on a phone has nothing to mirror against, so
	 *  there it falls back to the same name-left/amount-right shape as Incoming. */
	mirrored: boolean;
	/** Reveal the next payment under the name, and treat the list as a timeline. */
	showSchedule: boolean;
	today: string;
	/** a reminder is scheduled for this row (shown as a small bell by the name) */
	reminderOn: boolean;
	reminderDays: number;
	onEdit: () => void;
}) {
	const { scale, suffix } = usePlanPeriod();
	const expired = isExpired(exp, today);
	// one lookup serves the schedule line and the reminder bell's date
	const next = showSchedule || reminderOn ? nextPayment(exp, today) : null;
	const due = showSchedule ? next : null;
	const reminderDue = reminderOn ? next : null;
	const days = due ? daysUntil(due, today) : null;
	// Imminent enough that you'd want to know the balance is there. Not an alarm, just a nudge.
	const soon = days != null && days <= 7;

	return (
		<li
			className={`relative flex items-center gap-3 border-border border-b py-2.5 transition-colors hover:bg-secondary/20 max-md:py-0 ${expired ? "opacity-40" : ""}`}
		>
			{/* An ended expense keeps its row — deleting it would lose the record — but drops out of every
			    total, so it gets no depth bar either: there is nothing left for it to be a share of. */}
			{!expired && (
				<Depth pct={pct} side={mirrored ? "left" : "right"} tone={OUT} />
			)}
			{/* The whole tile opens the editor — see StandaloneRow for why the hover icons are gone. */}
			<button
				type="button"
				onClick={onEdit}
				aria-label={`Edit ${exp.name}`}
				className={`relative flex min-w-0 flex-1 cursor-pointer items-center gap-3 ${PHONE_ROW} ${mirrored ? "" : "flex-row-reverse"}`}
			>
				<span
					className={`block shrink-0 whitespace-nowrap ${mirrored ? "text-left" : "text-right"}`}
				>
					<span
						className={`tnum block font-medium ${expired ? "line-through" : ""}`}
						style={{ color: OUT }}
					>
						<MoneyNative
							amount={scale(monthlyAmount(exp))}
							code={exp.currency ?? "INR"}
						/>
					</span>
					{/* The period suffix labels the figure above; a non-monthly bill also keeps its real contract
					    alongside, because "₹19,239 /yr" is what actually leaves the account and no rescaling of
					    it into a weekly average should hide that. */}
					<span className={`block ${SUFFIX} text-muted-foreground`}>
						{suffix}
						{exp.cadence !== "monthly" && (
							<>
								{" · "}
								<MoneyNative amount={exp.amount} code={exp.currency ?? "INR"} />
								{CADENCE_LABEL[exp.cadence] ?? ""}
							</>
						)}
					</span>
				</span>
				<span
					className={`block min-w-0 flex-1 ${mirrored ? "text-right" : "text-left"}`}
				>
					<span
						className={`flex min-w-0 items-center gap-1.5 ${mirrored ? "justify-end" : ""}`}
					>
						<span className="truncate font-medium">{exp.name}</span>
						{reminderDue && (
							<span
								role="img"
								aria-label={reminderLabel(reminderDays, reminderDue)}
								title={reminderLabel(reminderDays, reminderDue)}
								className="shrink-0"
							>
								<Bell className="size-3 text-muted-foreground" />
							</span>
						)}
					</span>
					{/* Category and schedule share one line — a second line per row would cost more vertical
					    space than the dates are worth, and on a phone the list is the whole screen. */}
					<span className="block truncate text-muted-foreground text-xs">
						{[
							exp.category &&
								(CATEGORY_BY_KEY.get(exp.category)?.label ?? exp.category),
							exp.paidWith,
						]
							.filter(Boolean)
							.join(" · ")}
						{due && (
							<>
								{(exp.category || exp.paidWith) && " · "}
								<span style={soon ? { color: OUT } : undefined}>
									{relativeDue(days ?? 0)}
								</span>
							</>
						)}
						{showSchedule && !due && (
							<>
								{(exp.category || exp.paidWith) && " · "}
								{expired ? "ended" : "no date set"}
							</>
						)}
					</span>
				</span>
			</button>
		</li>
	);
}

// ── forms ─────────────────────────────────────────────────────────────────────────────────────────────
/** Groups and platforms already in use, most-used first — what the holding form suggests. */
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
		for (const c of cardsQ.data ?? []) if (c.active) add(c.name, "card");
		for (const m of PAYMENT_METHODS) add(m, "");
		return [...used, ...more];
	}, [recurring.data, cardsQ.data]);
}

function InvestmentForm({
	initial,
	pending,
	submitLabel,
	onSubmit,
	onCancel,
	onDelete,
}: {
	initial?: Investment;
	pending: boolean;
	submitLabel: string;
	onSubmit: (d: InvestmentDraft) => void;
	onCancel?: () => void;
	onDelete?: () => void;
}) {
	const { enabled } = useMoney();
	const phone = useIsPhone();
	// desktop number fields keep whatever the browser accepted, exponents included
	const num = (v: string) => (phone ? numeric(v) : v);
	const [cls, setCls] = useState<IncomeClass>(initial?.incomeClass ?? "income");
	const [payout, setPayout] = useState<Payout>(
		(initial?.payout as Payout) ?? "cash",
	);
	const [name, setName] = useState(initial?.name ?? "");
	const [type, setType] = useState<InvestmentType>(initial?.type ?? "bond");
	const [group, setGroup] = useState(initial?.group ?? "");
	const [platform, setPlatform] = useState(initial?.platform ?? "");
	const holdingSuggestions = useHoldingSuggestions();
	const [currency, setCurrency] = useState(initial?.currency ?? "INR");
	const [value, setValue] = useState(str(initial?.currentValue));
	// Exact, not rounded: rounding here re-saved 7.75% as 7.8% on any edit. toFixed(6) only strips float
	// noise (0.0775 × 100 = 7.750000000000001); Number() then drops the trailing zeros.
	const [ratePct, setRatePct] = useState(
		initial?.annualRate != null
			? String(Number((initial.annualRate * 100).toFixed(6)))
			: "",
	);
	const [monthly, setMonthly] = useState(str(initial?.expectedMonthlyInterest));
	// Stored as YYYY-MM-DD; a legacy value the app can't read shows as typed, flagged, until it's fixed.
	const [maturity, setMaturity] = useState<string | null>(
		initial?.maturityDate ?? "",
	);
	const maturityOk =
		maturity === "" || (maturity != null && isISODate(maturity));

	function submit(e: FormEvent) {
		e.preventDefault();
		if (!name.trim()) return;
		const d: InvestmentDraft = {
			name: name.trim(),
			type,
			incomeClass: cls,
			currency,
		};
		if (group.trim()) d.group = group.trim();
		if (platform.trim()) d.platform = platform.trim();
		if (value) d.currentValue = Number(value);
		if (ratePct) d.annualRate = Number(ratePct) / 100;
		// An edit always sends it, so emptying the field clears the stored date; a new holding omits it.
		if (maturity || initial) d.maturityDate = maturity ?? "";
		if (cls === "income") {
			d.payout = payout;
			if (monthly) d.expectedMonthlyInterest = Number(monthly);
			// Emptied on an edit: clear the stored figure, so income falls back to rate × value. A new holding
			// with the field empty just omits it.
			else if (initial?.expectedMonthlyInterest != null)
				d.expectedMonthlyInterest = null;
		}
		onSubmit(d);
	}

	const disabled = !name.trim() || !maturityOk;
	const fields = {
		name: (
			<Field key="name" label="Name">
				<Input
					value={name}
					onChange={(e) => setName(e.target.value)}
					placeholder="Wint T1"
					required
					{...(phone ? NEXT_FIELD : {})}
				/>
			</Field>
		),
		type: (
			<Field key="type" label="Type">
				<NativeSelect
					value={type}
					onChange={(v) => setType(v as InvestmentType)}
					sheetTitle="Type"
					options={INVESTMENT_TYPES.map((t) => ({
						value: t,
						label: TYPE_LABEL[t],
					}))}
				/>
			</Field>
		),
		group: (
			<Field key="group" label="Group (optional)">
				<SuggestInput
					value={group}
					onChange={setGroup}
					suggestions={holdingSuggestions.groups}
					placeholder="Bonds, FDs…"
				/>
			</Field>
		),
		platform: (
			<Field key="platform" label="Platform">
				<SuggestInput
					value={platform}
					onChange={setPlatform}
					suggestions={holdingSuggestions.platforms}
					placeholder="Wint Wealth, SBI…"
				/>
			</Field>
		),
		currency: (
			<Field key="currency" label="Currency">
				<NativeSelect
					value={currency}
					onChange={setCurrency}
					sheetTitle="Currency"
					options={enabled.map((c) => ({
						value: c.code,
						label: `${c.symbol} ${c.code}`,
					}))}
				/>
			</Field>
		),
		value: (
			<Field key="value" label="Value">
				<Input
					{...decimalInput(phone)}
					min={0}
					step="any"
					value={value}
					onChange={(e) => setValue(num(e.target.value))}
					className="tnum"
					placeholder="100000"
				/>
			</Field>
		),
		rate: (
			<Field key="rate" label="Rate % / yr, pre-tax">
				<Input
					{...decimalInput(phone)}
					step="any"
					value={ratePct}
					onChange={(e) => setRatePct(num(e.target.value))}
					className="tnum"
					placeholder="11"
				/>
			</Field>
		),
		monthly: cls === "income" && (
			<Field key="monthly" label="…or ₹ interest / mo">
				<Input
					{...decimalInput(phone)}
					min={0}
					step="any"
					value={monthly}
					onChange={(e) => setMonthly(num(e.target.value))}
					className="tnum"
					placeholder="explicit payout"
				/>
			</Field>
		),
		maturity: (
			<Field key="maturity" label="Maturity">
				<DateInput value={maturity} onChange={setMaturity} />
			</Field>
		),
	};
	// The two-column grid reads across in pairs; a single phone column reads down, so the figures that
	// decide the income (value, rate) come straight after the name instead of fifth and sixth.
	const order: (keyof typeof fields)[] = phone
		? [
				"name",
				"value",
				"rate",
				"monthly",
				"maturity",
				"type",
				"currency",
				"group",
				"platform",
			]
		: [
				"name",
				"type",
				"group",
				"platform",
				"currency",
				"value",
				"rate",
				"monthly",
				"maturity",
			];

	return (
		<form onSubmit={submit} className="flex flex-col gap-4 md:gap-2.5">
			{!phone && (
				<FormActions
					pending={pending}
					submitLabel={submitLabel}
					disabled={disabled}
					onCancel={onCancel}
					onDelete={onDelete}
				/>
			)}
			{/* On a phone each choice is a full-width two-way segment; on a desktop the four pills share a
			    line. `md:contents` drops the wrappers there, so the desktop row is the same flat row it was. */}
			<div className="flex flex-wrap gap-2 max-md:flex-col">
				<div className="flex gap-2 md:contents">
					<Pill active={cls === "income"} onClick={() => setCls("income")}>
						Income
					</Pill>
					<Pill active={cls === "growth"} onClick={() => setCls("growth")}>
						Growth
					</Pill>
				</div>
				{cls === "income" && (
					<div className="flex gap-2 md:contents">
						<span className="w-2 max-md:hidden" />
						<Pill active={payout === "cash"} onClick={() => setPayout("cash")}>
							Cash payout
						</Pill>
						<Pill
							active={payout === "accrue"}
							onClick={() => setPayout("accrue")}
						>
							Accrues
						</Pill>
					</div>
				)}
			</div>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-2">
				{order.map((k) => fields[k])}
			</div>
			{phone && (
				<PhoneFormActions
					pending={pending}
					submitLabel={submitLabel}
					disabled={disabled}
					deleteLabel="Delete holding"
					onDelete={onDelete}
				/>
			)}
		</form>
	);
}

function ExpenseForm({
	initial,
	pending,
	submitLabel,
	onSubmit,
	onCancel,
	onDelete,
}: {
	initial?: RecurringExpense;
	pending: boolean;
	submitLabel: string;
	onSubmit: (d: RecurringDraft) => void;
	onCancel?: () => void;
	onDelete?: () => void;
}) {
	const { enabled } = useMoney();
	const phone = useIsPhone();
	// desktop number fields keep whatever the browser accepted, exponents included
	const num = (v: string) => (phone ? numeric(v) : v);
	const [name, setName] = useState(initial?.name ?? "");
	const [amount, setAmount] = useState(str(initial?.amount));
	const [currency, setCurrency] = useState(initial?.currency ?? "INR");
	const [category, setCategory] = useState(initial?.category ?? "");
	const [paidWith, setPaidWith] = useState(initial?.paidWith ?? "");
	const paidWithSuggestions = usePaidWithSuggestions();
	const [cadence, setCadence] = useState<ExpenseCadence>(
		(initial?.cadence as ExpenseCadence) ?? "monthly",
	);
	// Stored as YYYY-MM-DD and shown DD-MM-YYYY; null while the typed text isn't a date yet.
	const [start, setStart] = useState<string | null>(
		toISODate(initial?.startDate) ?? "",
	);
	const [end, setEnd] = useState<string | null>(
		toISODate(initial?.endDate) ?? "",
	);
	const [remind, setRemind] = useState(initial?.remind ?? true);
	const hasDate = !!(start || end);

	function submit(e: FormEvent) {
		e.preventDefault();
		if (!name.trim() || !amount) return;
		const d: RecurringDraft = {
			name: name.trim(),
			amount: Number(amount),
			cadence,
			currency,
			// Always sent, empty included — clearing a date has to be able to erase the stored one.
			startDate: start ?? "",
			endDate: end ?? "",
			// Always sent, so the choice survives the owner adding a start date later.
			remind,
		};
		if (category.trim()) d.category = category.trim();
		// Always sent, so emptying the field clears what was stored.
		d.paidWith = paidWith.trim() || null;
		onSubmit(d);
	}

	const disabled = !name.trim() || !amount || start == null || end == null;
	const fields = {
		name: (
			<Field key="name" label="Name">
				<Input
					value={name}
					onChange={(e) => setName(e.target.value)}
					placeholder="Rent"
					required
					{...(phone ? NEXT_FIELD : {})}
				/>
			</Field>
		),
		category: (
			<Field key="category" label="Category">
				<NativeSelect
					value={category}
					onChange={setCategory}
					sheetTitle="Category"
					options={EXPENSE_CATEGORY_OPTIONS}
				/>
			</Field>
		),
		paidWith: (
			<Field key="paidWith" label="Paid with — optional">
				<SuggestInput
					value={paidWith}
					onChange={setPaidWith}
					suggestions={paidWithSuggestions}
					placeholder="card, UPI AutoPay…"
					maxLength={80}
				/>
			</Field>
		),
		currency: (
			<Field key="currency" label="Currency">
				<NativeSelect
					value={currency}
					onChange={setCurrency}
					sheetTitle="Currency"
					options={enabled.map((c) => ({
						value: c.code,
						label: `${c.symbol} ${c.code}`,
					}))}
				/>
			</Field>
		),
		amount: (
			<Field key="amount" label="Amount">
				<Input
					{...decimalInput(phone)}
					value={amount}
					onChange={(e) => setAmount(num(e.target.value))}
					className="tnum"
					placeholder="12000"
				/>
			</Field>
		),
		cadence: (
			<Field key="cadence" label="Cadence">
				<NativeSelect
					value={cadence}
					onChange={(v) => setCadence(v as ExpenseCadence)}
					sheetTitle="Cadence"
					options={EXPENSE_CADENCES.map((c) => ({
						value: c,
						label: c.replace("_", "-"),
					}))}
				/>
			</Field>
		),
		// Both dates are optional. Without a start date the expense still counts in full — it simply has no
		// schedule to show. An end date in the past stops it counting at all.
		start: (
			<Field key="start" label="First payment — optional">
				<DateInput value={start} onChange={setStart} max={end || undefined} />
			</Field>
		),
		end: (
			<Field key="end" label="Last payment — optional">
				<DateInput value={end} onChange={setEnd} min={start || undefined} />
			</Field>
		),
		// A reminder needs a date to count down to (a start date for charges, an end date for the ending notice), so with neither the toggle is shown but inert.
		remind: (
			<Field key="remind" label="Reminder">
				<button
					type="button"
					onClick={() => setRemind(!remind)}
					aria-pressed={remind && hasDate}
					disabled={!hasDate}
					className="flex h-9 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-left text-sm transition-colors hover:bg-secondary/40 disabled:cursor-not-allowed disabled:opacity-50 max-md:h-11"
					style={
						remind && hasDate
							? {
									color: OUT,
									background: tint(OUT, 10),
									borderColor: tint(OUT, 35),
								}
							: undefined
					}
				>
					{remind && hasDate ? (
						<Bell className="size-4 shrink-0" />
					) : (
						<BellOff className="size-4 shrink-0" />
					)}
					<span className="min-w-0">Remind me before this charges</span>
				</button>
				{!hasDate && (
					<span className="text-muted-foreground text-xs">
						Add a start or end date to get reminders
					</span>
				)}
			</Field>
		),
	};
	// Read down a single phone column, what it costs and how often come straight after the name.
	const order: (keyof typeof fields)[] = phone
		? [
				"name",
				"amount",
				"cadence",
				"category",
				"paidWith",
				"currency",
				"start",
				"end",
				"remind",
			]
		: [
				"name",
				"category",
				"paidWith",
				"currency",
				"amount",
				"cadence",
				"start",
				"end",
				"remind",
			];

	return (
		<form onSubmit={submit} className="flex flex-col gap-4 md:gap-2.5">
			{!phone && (
				<FormActions
					pending={pending}
					submitLabel={submitLabel}
					disabled={disabled}
					onCancel={onCancel}
					onDelete={onDelete}
				/>
			)}
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-2">
				{order.map((k) => fields[k])}
			</div>
			<ExpenseFootnote
				exp={{
					...(initial ?? { id: "", name: "", cadence, active: true }),
					amount: Number(amount) || 0,
					cadence,
					currency,
					startDate: start || undefined,
					endDate: end || undefined,
				}}
			/>
			{phone && (
				<PhoneFormActions
					pending={pending}
					submitLabel={submitLabel}
					disabled={disabled}
					deleteLabel="Delete expense"
					onDelete={onDelete}
				/>
			)}
		</form>
	);
}

/**
 * What this expense has taken so far, and — when it has ended — that it no longer counts.
 *
 * The figure is `amount × payments since the first`, which assumes the price never moved and nothing was
 * ever missed. That assumption is why it says *committed* and not *paid*, and why the caveat is on screen
 * rather than buried: the app has no evidence any of these payments actually cleared. Shown only in the
 * editor, where there is room to qualify it — never on a row, where it would read as a fact.
 */
function ExpenseFootnote({ exp }: { exp: RecurringExpense }) {
	const { fmtNative } = useMoney();
	const today = todayISO();
	const paid = estimatedPaid(exp, today);
	const expired = isExpired(exp, today);
	const since = toISODate(exp.startDate);
	if (!expired && (paid <= 0 || !since)) return null;

	return (
		<div className="flex flex-col gap-1 border-border/60 border-t pt-2.5 text-xs">
			{expired && (
				<p style={{ color: OUT }}>
					Ended {formatDate(exp.endDate)} — no longer counted toward coverage.
				</p>
			)}
			{paid > 0 && since && (
				<p className="text-muted-foreground">
					<span className="tnum text-foreground/80">
						≈ {fmtNative(paid, exp.currency ?? "INR")}
					</span>{" "}
					committed since {formatDate(since)} — estimated from the cadence, so
					it assumes the price never changed and nothing was missed.
				</p>
			)}
		</div>
	);
}

// ── shared bits ───────────────────────────────────────────────────────────────────────────────────────
/**
 * The editors' container: a bottom sheet on a phone, a centred modal on a desktop.
 *
 * These forms used to expand inline inside the row. That worked at six fields and stopped working at
 * eight — inside a column that is half the page on a desktop and the entire width of a phone, a two-column
 * grid of inputs had nowhere to go. The dialog gives both the same room and takes the layout constraint off
 * the list, which is the part that has to stay scannable.
 */
function EditorDialog({
	open,
	onOpenChange,
	tone,
	title,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	tone: string;
	title: string;
	children: ReactNode;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				title={title}
				className="border-t-2"
				style={{ borderTopColor: tone }}
			>
				{children}
			</DialogContent>
		</Dialog>
	);
}

function ColHeader({
	tone,
	label,
	total,
	side,
}: {
	tone: string;
	label: string;
	total: number;
	side?: "left" | "right";
}) {
	return (
		<div
			className={`flex items-center justify-between gap-2 border-b-2 pb-2 ${side === "right" ? "flex-row-reverse" : ""}`}
			style={{ borderColor: tint(tone, 40) }}
		>
			<span
				className={`flex items-center gap-2 ${side === "right" ? "flex-row-reverse" : ""}`}
			>
				<span
					className="size-2 rounded-full"
					style={{ backgroundColor: tone }}
				/>
				<h2 className="font-display font-medium text-lg">{label}</h2>
			</span>
			{/* The totals sit on the inner edge of each column, so the two meet in the middle of the page. */}
			<TotalButton
				total={total}
				tone={tone}
				side={side === "right" ? "out" : "in"}
			/>
		</div>
	);
}

function Depth({
	pct,
	side,
	tone,
}: {
	pct: number;
	side: "left" | "right";
	tone: string;
}) {
	return (
		<div
			className={`pointer-events-none absolute inset-y-1 ${side === "right" ? "right-0" : "left-0"} rounded-sm`}
			style={{ width: `${Math.max(pct, 1.5)}%`, background: tint(tone, 12) }}
		/>
	);
}

/**
 * A phone editor's actions: Delete as its own row at the end of the form, well apart from Save, and Save
 * full width in a bar pinned to the bottom of the sheet, where the thumb already is and where it stays in
 * reach while the keyboard is up. No Cancel: the sheet's close button and a swipe down already do that.
 */
function PhoneFormActions({
	pending,
	submitLabel,
	disabled,
	deleteLabel,
	onDelete,
}: {
	pending: boolean;
	submitLabel: string;
	disabled: boolean;
	deleteLabel: string;
	onDelete?: () => void;
}) {
	return (
		<>
			{onDelete && (
				<ArmedDelete
					onConfirm={onDelete}
					label={deleteLabel}
					size="sm"
					className="mt-1 h-12 w-full rounded-xl border border-border text-[var(--uncovered)] text-sm"
				/>
			)}
			{/* The sheet's bottom padding is pulled back under the bar (margin for the flow, a negative
			    `bottom` because sticky stops at the scroller's padding edge), so it sits flush on the edge. */}
			<div className="sticky -bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-10 -mx-5 -mb-[max(1.25rem,env(safe-area-inset-bottom))] border-border border-t bg-card px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
				<Button
					type="submit"
					disabled={pending || disabled}
					className="h-12 w-full rounded-xl text-base"
				>
					<Check className="size-4" /> {submitLabel}
				</Button>
			</div>
		</>
	);
}

function FormActions({
	pending,
	submitLabel,
	disabled,
	onCancel,
	onDelete,
}: {
	pending: boolean;
	submitLabel: string;
	disabled: boolean;
	onCancel?: () => void;
	onDelete?: () => void;
}) {
	return (
		<div className="flex items-center gap-2 border-current/15 border-b pb-2.5">
			{/* Delete sits opposite Save and Cancel, out of reach of the thumb that just opened this. Safe at
			    the top of the tab order too, because the first press only arms it. */}
			{onDelete && (
				<ArmedDelete onConfirm={onDelete} label="Delete" size="sm" />
			)}
			<div className="ml-auto flex items-center gap-2">
				<Button type="submit" size="sm" disabled={pending || disabled}>
					<Check className="size-3.5" /> {submitLabel}
				</Button>
				{onCancel && (
					<Button type="button" size="sm" variant="ghost" onClick={onCancel}>
						<X className="size-3.5" /> Cancel
					</Button>
				)}
			</div>
		</div>
	);
}

/** "1 holding", "9 expenses" */
const countLabel = (n: number, noun: string) =>
	`${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * The bar over a list on a phone: how many there are on the left, the list's actions on the right, and Add
 * as a 44px primary pill. At the top rather than after the last row, so adding never means scrolling past
 * everything already there.
 */
function PhoneListBar({
	caption,
	addLabel,
	onAdd,
	children,
}: {
	caption: string;
	/** the accessible name; the pill itself just says Add, the tab above already says what to */
	addLabel: string;
	onAdd: () => void;
	children?: ReactNode;
}) {
	return (
		<div className="flex items-center gap-2 pb-2">
			<span className="min-w-0 flex-1 truncate text-muted-foreground text-sm">
				{caption}
			</span>
			{children}
			<button
				type="button"
				onClick={onAdd}
				aria-label={addLabel}
				className="pressable flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-primary pr-4 pl-3.5 font-medium text-primary-foreground text-sm"
			>
				<Plus className="size-4" />
				Add
			</button>
		</div>
	);
}

function AddButton({
	onClick,
	children,
}: {
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			className="mt-2 flex items-center gap-2 self-start rounded-lg px-2 py-1.5 text-muted-foreground text-sm transition-colors hover:bg-secondary hover:text-foreground"
		>
			<Plus className="size-4" /> {children}
		</button>
	);
}

function Empty({ children }: { children: ReactNode }) {
	return <li className="py-4 text-muted-foreground text-sm">{children}</li>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex flex-col gap-1">
			<span className="text-muted-foreground text-xs">{label}</span>
			{children}
		</div>
	);
}

function Pill({
	active,
	onClick,
	children,
}: {
	active: boolean;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={active}
			className={`rounded-full border px-3 py-1 text-sm transition-colors max-md:h-11 max-md:flex-1 max-md:px-4 ${active ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:bg-secondary max-md:active:bg-secondary"}`}
		>
			{children}
		</button>
	);
}

function NativeSelect({
	value,
	onChange,
	options,
	sheetTitle,
}: {
	value: string;
	onChange: (v: string) => void;
	options: { value: string; label: string }[];
	/** what the picker sheet is called on a phone — the field's label */
	sheetTitle?: string;
}) {
	return (
		<Select
			value={value}
			onValueChange={onChange}
			options={options}
			sheetTitle={sheetTitle}
			aria-label={sheetTitle}
			className="h-9 rounded-md"
		/>
	);
}

/**
 * An amount or rate field. On a phone it is a text field with the decimal keypad rather than
 * `type="number"`: the number type brings spinners, swallows a pasted "1,00,000" as empty, and on iOS opens
 * the full keyboard. On a desktop it stays the number field it was, arrow keys and all.
 */
function decimalInput(phone: boolean) {
	return phone
		? ({ type: "text", inputMode: "decimal", ...NEXT_FIELD } as const)
		: ({ type: "number" } as const);
}

/** Digits, one decimal point and a leading minus — what a typed or pasted figure is reduced to. */
function numeric(v: string): string {
	const cleaned = v.replace(/[^\d.-]/g, "");
	const [whole = "", ...rest] = cleaned.split(".");
	const sign = whole.startsWith("-") ? "-" : "";
	const digits = whole.replace(/-/g, "");
	return `${sign}${digits}${rest.length ? `.${rest.join("")}` : ""}`;
}

/**
 * The keyboard's return key says "Next" and does that: it moves to the next text field in the form rather
 * than submitting it, which is what Enter in a single-line field would otherwise do. Saving is the button.
 */
const NEXT_FIELD = {
	enterKeyHint: "next",
	onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
		const form = e.currentTarget.form;
		if (!form) return;
		const inputs = [
			...form.querySelectorAll<HTMLInputElement>(
				"input:not([type=hidden]):not([tabindex='-1']):not(:disabled)",
			),
		];
		const next = inputs[inputs.indexOf(e.currentTarget) + 1];
		if (!next) return;
		e.preventDefault();
		next.focus();
	},
} as const;

function str(n: number | undefined): string {
	return n != null ? String(n) : "";
}
