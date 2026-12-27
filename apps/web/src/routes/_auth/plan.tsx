import {
	CATEGORY_BY_KEY,
	convert,
	daysUntil,
	formatDate,
	type Investment,
	isCounted,
	isExpired,
	isMatured,
	monthlyAmount,
	nextPayment,
	type RecurringExpense,
	toISODate,
} from "@money/shared";
import { hasScheduledReminder } from "@money/shared/notifications";
import { Select } from "@money/ui/components/select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
	AlertTriangle,
	ArrowUpDown,
	Bell,
	ChevronRight,
	ChevronsUpDown,
	Plus,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ArmedDelete } from "@/components/armed-delete";
import { CoverageHistory } from "@/components/plan/coverage-history";
import { ExpenseSheet } from "@/components/plan/expense-sheet";
import { HoldingSheet } from "@/components/plan/holding-sheet";
import { Monogram } from "@/components/plan/item-sheet";
import { TaxModeChip } from "@/components/tax-mode-chip";
import { MoneyNative, useMoney } from "@/lib/currency";
import { formatRate } from "@/lib/format";
import { haptics } from "@/lib/haptics";
import { filterRollups, type OwnerFilter, ownersIn } from "@/lib/holding-owner";
import {
	type HoldingSort,
	soonestMaturing,
	sortRollups,
} from "@/lib/holding-sort";
import { useIsDesktop } from "@/lib/media";
import { usePeople } from "@/lib/people";
import { usePlanPeriod } from "@/lib/period";
import { platformLabel, platformsOf } from "@/lib/platforms";
import { usePreference } from "@/lib/preferences";
import { reminderLabel } from "@/lib/reminder-label";
import { useLayout } from "@/lib/use-layout";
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

type IncomeClass = "income" | "growth";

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
 * Which item's sheet is showing, seeded from a deep link's `openId` (now or when it arrives later).
 *
 * `id` outlives `open`, so a closing sheet keeps its content while it animates away; `key` changes on every
 * open, so each one starts from a fresh draft. `id: null` while open is the add-new sheet. Every way out
 * goes through `close`, which also tells the page to drop the link's search param.
 */
function useItemSheet(openId: string | undefined, onClosed: () => void) {
	const [sheet, setSheet] = useState<{
		id: string | null;
		open: boolean;
		n: number;
	}>({ id: openId ?? null, open: openId != null, n: 0 });
	useEffect(() => {
		if (openId) setSheet((s) => ({ id: openId, open: true, n: s.n + 1 }));
	}, [openId]);
	return {
		...sheet,
		key: `${sheet.id ?? "new"}:${sheet.n}`,
		/** open an item's sheet, or `null` for a new one */
		show: (id: string | null) =>
			setSheet((s) => ({ id, open: true, n: s.n + 1 })),
		close: () => {
			setSheet((s) => ({ ...s, open: false }));
			onClosed();
		},
	};
}

function PlanPage() {
	const qc = useQueryClient();
	const invalidate = () => qc.invalidateQueries();

	const money = useMoney();
	const desktop = useIsDesktop();
	// A phone layout can switch investments off: then this page is only the recurring expenses — no coverage,
	// no holdings, no Incoming/Outgoing switch — and in a one-tab layout it is simply "Subscriptions".
	const layout = useLayout();
	const invest = layout.investments;
	const [storedTab, setTab] = usePreference("plan.tab");
	const tab = invest ? storedTab : "outgoing";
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
		holding != null &&
		(investments.data ?? []).some((i) => i.id === holding && isCounted(i));
	// Someone else's own money isn't on this page: Tax lists it.
	const holdingElsewhere =
		holding != null &&
		(investments.data ?? []).some((i) => i.id === holding && !isCounted(i));
	useEffect(() => {
		if (holdingElsewhere && holding)
			navigate({ to: "/tax", search: { holding }, replace: true });
	}, [holdingElsewhere, holding, navigate]);
	// a phone shows one column at a time — switch to the one the link points into
	useEffect(() => {
		if (expenseFound) setTab("outgoing");
	}, [expenseFound, setTab]);
	useEffect(() => {
		// With investments hidden on this phone there is no holding to show; leave the saved tab alone.
		if (holdingFound && invest) setTab("incoming");
	}, [holdingFound, invest, setTab]);
	// A link to something deleted: nothing to open, and the stale param shouldn't linger.
	const expenseGone =
		expense != null && recurring.data != null && !expenseFound;
	const holdingGone =
		holding != null &&
		investments.data != null &&
		!holdingFound &&
		!holdingElsewhere;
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
					<div className="flex items-end justify-between gap-3">
						<h1 className="font-display font-medium text-3xl tracking-tight">
							{layout.single && !invest ? "Subscriptions" : "Plan"}
						</h1>
						{/* The Incoming/Outgoing switch carries the totals; without it, the total sits up here. */}
						{!invest && <TotalButton total={totalOut} tone={OUT} side="out" />}
					</div>
					{/* Two lines of explanation the owner has read before; on a phone they push the list down. */}
					<p className="text-muted-foreground max-md:hidden">
						Passive income you expect vs the recurring life it has to cover —
						laddered from cash-in-hand up to total return.
					</p>
				</header>

				{/* On a phone these two collapse to a single summary line each, so the lists — the thing you
				    actually came to read — are on screen without scrolling past context you already know. */}
				{invest && (
					<LadderCard
						ladder={ladder.data as Ladder | undefined}
						collapsible={!desktop}
					/>
				)}

				{/* The trend chart is a desktop affordance: a 12-month dual-axis plot squeezed into 375px is
				    unreadable, and it is the heaviest thing on the page. Branching here rather than hiding it
				    with CSS means the phone never fetches the history or mounts recharts at all. */}
				{desktop && <CoverageHistory />}

				{invest && (
					<MaturityAlerts
						collapsible={!desktop}
						expenses={totalOut}
						onDone={invalidate}
						openId={owner === "banner" ? holding : undefined}
						onClosed={clearLink}
					/>
				)}

				{!desktop && invest && (
					<ColumnTabs
						tab={tab}
						onChange={setTab}
						totalIn={totalIn}
						totalOut={totalOut}
					/>
				)}

				<div className="grid grid-cols-1 gap-x-10 gap-y-8 md:grid-cols-2">
					{invest && (desktop || tab === "incoming") && (
						<IncomingColumn
							rollups={rollups}
							max={maxIn}
							total={totalIn}
							expenses={totalOut}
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
	expenses,
	onDone,
	openId,
	onClosed,
}: {
	collapsible: boolean;
	/** monthly recurring total, INR — what a holding's share of the bills is measured against */
	expenses: number;
	onDone: () => void;
	/** a deep link asking for this holding's editor */
	openId?: string;
	onClosed: () => void;
}) {
	const money = useMoney();
	const invs = useQuery(orpc.plan.investments.queryOptions());
	const sheet = useItemSheet(openId, onClosed);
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
	// Someone else's own money matures on their page, under Tax.
	const all = (invs.data ?? []).filter(isCounted);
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

	const editingInv = all.find((i) => i.id === sheet.id);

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
									onClick={() => sheet.show(inv.id)}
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
									onClick={() => sheet.show(inv.id)}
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
										onClick={() => sheet.show(inv.id)}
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

			{editingInv && (
				<HoldingSheet
					key={sheet.key}
					open={sheet.open}
					initial={editingInv}
					expenses={expenses}
					pending={update.isPending}
					onClose={sheet.close}
					onDelete={() => {
						del.mutate({ id: Number(editingInv.id) });
						sheet.close();
					}}
					onSave={(d) => {
						update.mutate({ id: Number(editingInv.id), ...d });
						sheet.close();
					}}
				/>
			)}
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
	expenses,
	desktop,
	onDone,
	openId,
	onClosed,
}: {
	rollups: Rollup[];
	max: number;
	total: number;
	/** monthly recurring total, INR — what a holding's share of the bills is measured against */
	expenses: number;
	/** md and up: both columns are on screen together. */
	desktop: boolean;
	onDone: () => void;
	/** a deep link asking for this holding's editor */
	openId?: string;
	onClosed: () => void;
}) {
	const sheet = useItemSheet(openId, onClosed);
	const [sort, setSort] = usePreference("plan.holdingSort");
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
	const editingInv = sheet.id
		? (stored.data ?? []).find((i) => i.id === sheet.id)
		: undefined;
	const { fmt } = useMoney();
	const { scale, suffix } = usePlanPeriod();
	const { nameOf } = usePeople();
	const [owner, setOwner] = useState<OwnerFilter>("all");
	const owners = ownersIn(rollups);
	// the last holding of whoever was picked may have moved to someone else
	const shownOwner = owner === "me" || owners.includes(owner) ? owner : "all";
	const shown = filterRollups(rollups, owners.length > 0 ? shownOwner : "all");
	const shownTotal =
		shown === rollups ? total : shown.reduce((sum, r) => sum + r.monthly, 0);
	const ownerSelect = (className: string) =>
		owners.length > 0 && (
			<Select
				value={shownOwner}
				onValueChange={setOwner}
				options={[
					{ value: "all", label: "Everyone's" },
					{ value: "me", label: "Mine" },
					...owners.map((id) => ({ value: id, label: nameOf(id) ?? "…" })),
				]}
				aria-label="Whose holdings"
				className={className}
			/>
		);
	const editingMonthly = rollups
		.flatMap((r) => r.members)
		.find((m) => m.id === sheet.id)?.monthly;

	return (
		<section className="flex flex-col">
			{desktop ? (
				<>
					<ColHeader tone={IN} label="Incoming" total={shownTotal} />
					<div className="flex items-center gap-2 py-1.5">
						<SortButton
							options={HOLDING_SORTS}
							value={sort}
							onChange={setSort}
						/>
						{ownerSelect(
							"h-7 w-auto max-w-40 rounded-md border-0 px-2 text-muted-foreground dark:bg-transparent",
						)}
					</div>
				</>
			) : (
				<PhoneListBar
					caption={countLabel(
						shown.reduce((n, r) => n + r.members.length, 0),
						"holding",
					)}
					addLabel="Add holding"
					onAdd={() => sheet.show(null)}
				>
					<SortButton
						options={HOLDING_SORTS}
						value={sort}
						onChange={setSort}
						phone
					/>
				</PhoneListBar>
			)}
			{!desktop && owners.length > 0 && (
				<div className="flex items-center justify-between gap-3 pb-2">
					{ownerSelect("h-11 w-auto max-w-52 rounded-full px-3.5 text-sm")}
					{shownOwner !== "all" && (
						<span className="tnum text-sm" style={{ color: IN }}>
							{fmt(scale(shownTotal))}
							<span className="text-muted-foreground text-xs"> {suffix}</span>
						</span>
					)}
				</div>
			)}
			<ul className="flex flex-col">
				{rollups.length === 0 && <Empty>No holdings yet.</Empty>}
				{sortRollups(shown, sort).map((r) =>
					r.group ? (
						<GroupRow
							key={`g:${r.group}`}
							rollup={r}
							nameOf={nameOf}
							pct={(r.monthly / max) * 100}
							byMaturity={sort === "maturity"}
							onEdit={sheet.show}
						/>
					) : (
						<StandaloneRow
							key={r.members[0]?.id ?? r.name}
							rollup={r}
							owner={nameOf(r.members[0]?.ownerId)}
							pct={(r.monthly / max) * 100}
							onEdit={() => r.members[0] && sheet.show(r.members[0].id)}
						/>
					),
				)}
			</ul>
			{desktop && (
				<AddButton onClick={() => sheet.show(null)}>Add holding</AddButton>
			)}

			{(sheet.id == null || editingInv) && (
				<HoldingSheet
					key={sheet.key}
					open={sheet.open}
					initial={editingInv}
					monthly={editingMonthly}
					expenses={expenses}
					pending={editingInv ? update.isPending : add.isPending}
					onClose={sheet.close}
					onDelete={
						editingInv
							? () => {
									del.mutate({ id: Number(editingInv.id) });
									sheet.close();
								}
							: undefined
					}
					onSave={(d) => {
						if (editingInv) update.mutate({ id: Number(editingInv.id), ...d });
						else add.mutate(d);
						sheet.close();
					}}
				/>
			)}
		</section>
	);
}

function StandaloneRow({
	rollup,
	owner,
	pct,
	onEdit,
}: {
	rollup: Rollup;
	/** whose name it is in, when that isn't the app's owner */
	owner: string | null;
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
				aria-label={`Open ${rollup.name}`}
				className={`relative flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left ${PHONE_ROW}`}
			>
				<Monogram name={rollup.name} color={rollup.members[0]?.color} />
				<span className="min-w-0 flex-1">
					<span className="block truncate font-medium">{rollup.name}</span>
					<span className="flex items-center gap-2 text-muted-foreground text-xs">
						<span className="truncate">
							{owner ? `${owner} · ` : ""}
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
	nameOf,
	pct,
	byMaturity,
	onEdit,
}: {
	rollup: Rollup;
	nameOf: (id: string | undefined) => string | null;
	pct: number;
	/** the list is a timeline: show the soonest maturity inside, which is what placed the group here */
	byMaturity: boolean;
	onEdit: (id: string) => void;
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
					<Monogram name={rollup.name} />
					<span className="min-w-0">
						<span className="block truncate font-medium">{rollup.name}</span>
						<span className="flex items-center gap-2 text-muted-foreground text-xs">
							<span className="truncate">
								{countLabel(rollup.members.length, "holding")}
								{rollup.rate != null ? ` · ${formatRate(rollup.rate)} wtd` : ""}
								{withPlatform(platformLabel(platforms, rollup.name))}
							</span>
							{byMaturity && (
								<MaturityMini inv={soonestMaturing(rollup.members)} />
							)}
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
							owner={nameOf(m.ownerId)}
							showPlatform={platforms.length > 1}
							onEdit={() => onEdit(m.id)}
						/>
					))}
				</ul>
			)}
		</li>
	);
}

function MemberRow({
	inv,
	owner,
	showPlatform,
	onEdit,
}: {
	inv: Member;
	/** whose name it is in, when that isn't the app's owner */
	owner: string | null;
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
				aria-label={`Open ${inv.name}`}
				className={`flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left ${PHONE_ROW}`}
			>
				<Monogram name={inv.name} color={inv.color} size="sm" />
				<span className="block min-w-0 flex-1">
					<span className="block truncate text-sm">{inv.name}</span>
					<span className="flex items-center gap-2 text-muted-foreground text-xs">
						<span className="max-md:truncate">
							{owner ? `${owner} · ` : ""}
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
	const sheet = useItemSheet(openId, onClosed);
	// The row bell mirrors what the daily run would actually push; no bells until prefs have loaded.
	const prefs = useQuery(orpc.notifications.prefs.queryOptions()).data;
	const reminderDays = prefs?.kinds.subscription_due.days ?? 0;
	const remindersOn =
		prefs?.enabled === true && prefs.kinds.subscription_due.enabled;
	const [sort, setSort] = usePreference("plan.sort");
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

	// Biggest first is the default, the answer to "what is this costing me". By due date answers "what is
	// about to leave", and undated expenses have no place on that timeline, so they fall to the bottom rather
	// than being dropped or pretending to be due.
	const ordered =
		sort === "due"
			? [...rows].sort((a, b) => {
					const da = nextPayment(a, today);
					const db = nextPayment(b, today);
					if (da && db) return da < db ? -1 : da > db ? 1 : 0;
					return da ? -1 : db ? 1 : 0;
				})
			: sort === "name"
				? [...rows].sort((a, b) =>
						a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
					)
				: rows;

	const editingExp = sheet.id ? rows.find((e) => e.id === sheet.id) : undefined;

	return (
		<section className="flex flex-col">
			{desktop ? (
				<>
					<ColHeader tone={OUT} label="Outgoing" total={total} side="right" />
					<div className="flex justify-end py-1.5">
						<SortButton
							options={EXPENSE_SORTS}
							value={sort}
							onChange={setSort}
						/>
					</div>
				</>
			) : (
				<PhoneListBar
					caption={countLabel(rows.length, "expense")}
					addLabel="Add recurring expense"
					onAdd={() => sheet.show(null)}
				>
					<SortButton
						options={EXPENSE_SORTS}
						value={sort}
						onChange={setSort}
						phone
					/>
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
						byDue={sort === "due"}
						today={today}
						reminderOn={remindersOn && hasScheduledReminder(exp, today)}
						reminderDays={reminderDays}
						onEdit={() => sheet.show(exp.id)}
					/>
				))}
			</ul>
			{desktop && (
				<AddButton onClick={() => sheet.show(null)}>
					Add recurring expense
				</AddButton>
			)}

			{(sheet.id == null || editingExp) && (
				<ExpenseSheet
					key={sheet.key}
					open={sheet.open}
					initial={editingExp}
					pending={editingExp ? update.isPending : add.isPending}
					onClose={sheet.close}
					onDelete={
						editingExp
							? () => {
									del.mutate({ id: Number(editingExp.id) });
									sheet.close();
								}
							: undefined
					}
					onSave={(d) => {
						if (editingExp) update.mutate({ id: Number(editingExp.id), ...d });
						else add.mutate(d);
						sheet.close();
					}}
				/>
			)}
		</section>
	);
}

/** One way to order a list. A tap on the sort button moves to the next in the array; the first is the default. */
type SortOption<K extends string> = { key: K; label: string };

/** Biggest first (what is this costing me), next due (what is about to leave), A–Z (where is it). */
const EXPENSE_SORTS: SortOption<"size" | "due" | "name">[] = [
	{ key: "size", label: "Biggest" },
	{ key: "due", label: "Next due" },
	{ key: "name", label: "A–Z" },
];

/**
 * Value (where the money sits), earning (what pays the bills), rate (what is working hardest), maturing
 * (what needs redeploying next), A–Z. Not "Biggest": the row's bar measures the monthly return, so on this
 * side that word could mean either figure.
 */
const HOLDING_SORTS: SortOption<HoldingSort>[] = [
	{ key: "value", label: "Highest value" },
	{ key: "monthly", label: "Top earning" },
	{ key: "rate", label: "Best rate" },
	{ key: "maturity", label: "Maturing" },
	{ key: "name", label: "A–Z" },
];

/**
 * How a list is ordered, cycled with one tap. It sits above the list rather than in the column header
 * because on a phone that header isn't rendered (the tab bar stands in for it).
 */
function SortButton<K extends string>({
	options,
	value,
	onChange,
	phone,
}: {
	options: SortOption<K>[];
	value: K;
	onChange: (v: K) => void;
	/** a 44px pill in the phone list bar, rather than a small chip on its own line */
	phone?: boolean;
}) {
	// an unknown stored value reads as the default, the first option
	const at = Math.max(
		0,
		options.findIndex((o) => o.key === value),
	);
	const cur = options[at];
	const next = options[(at + 1) % options.length];
	if (!cur || !next) return null;
	return (
		<button
			type="button"
			onClick={() => {
				haptics.selected();
				onChange(next.key);
			}}
			title="Change the order"
			aria-label={`Sorted by ${cur.label}. Tap to change.`}
			className={
				phone
					? "pressable flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border px-3.5 text-sm transition-colors"
					: "flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-muted-foreground text-xs transition-colors hover:bg-secondary hover:text-foreground"
			}
		>
			<ArrowUpDown className={phone ? "size-4" : "size-3.5"} />
			{cur.label}
		</button>
	);
}

function OutgoingRow({
	exp,
	pct,
	mirrored,
	byDue,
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
	/** the list is a timeline: an undated row says so, rather than staying quiet */
	byDue: boolean;
	today: string;
	/** a reminder is scheduled for this row (shown as a small bell by the name) */
	reminderOn: boolean;
	reminderDays: number;
	onEdit: () => void;
}) {
	const { scale, suffix } = usePlanPeriod();
	const expired = isExpired(exp, today);
	// one lookup serves the schedule line and the reminder bell's date
	const due = nextPayment(exp, today);
	const reminderDue = reminderOn ? due : null;
	const days = due ? daysUntil(due, today) : null;
	// Imminent enough that you'd want to know the balance is there. Not an alarm, just a nudge.
	const soon = days != null && days <= 7;
	// The note says what *this* one is ("Max 5x plan"); without one, the category says what kind it is.
	const what =
		exp.notes ||
		(exp.category &&
			(CATEGORY_BY_KEY.get(exp.category)?.label ?? exp.category));
	const when = due
		? relativeDue(days ?? 0)
		: byDue
			? expired
				? "ended"
				: "no date set"
			: null;

	return (
		<li
			className={`relative flex items-center gap-3 border-border border-b py-2.5 transition-colors hover:bg-secondary/20 max-md:py-0 ${expired ? "opacity-40" : ""}`}
		>
			{/* An ended expense keeps its row — deleting it would lose the record — but drops out of every
			    total, so it gets no depth bar either: there is nothing left for it to be a share of. */}
			{!expired && (
				<Depth pct={pct} side={mirrored ? "left" : "right"} tone={OUT} />
			)}
			{/* The whole tile opens the sheet — see StandaloneRow for why the hover icons are gone. */}
			<button
				type="button"
				onClick={onEdit}
				aria-label={`Open ${exp.name}`}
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
					{/* What it is and when it next charges share one line — a second line per row would cost more
					    vertical space than they're worth, and on a phone the list is the whole screen. */}
					<span className="block truncate text-muted-foreground text-xs">
						{what}
						{what && when && " · "}
						{when && (
							<span style={soon ? { color: OUT } : undefined}>{when}</span>
						)}
					</span>
				</span>
				<Monogram name={exp.name} color={exp.color} />
			</button>
		</li>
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
