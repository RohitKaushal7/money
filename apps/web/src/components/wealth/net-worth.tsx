import {
	formatDate,
	type NetworthPoint,
	type NetworthSeries,
	networthSeries,
	partChanges,
	todayISODate,
	withToday,
} from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Sheet } from "@money/ui/components/sheet";
import { useIsPhone } from "@money/ui/hooks/use-media-query";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	ChevronDown,
	ChevronRight,
	Plus,
	TrendingDown,
	TrendingUp,
} from "lucide-react";
import { useState } from "react";
import {
	Area,
	Bar,
	Cell,
	ComposedChart,
	ReferenceDot,
	ReferenceLine,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { ArmedDelete } from "@/components/armed-delete";
import { DateInput } from "@/components/date-input";
import {
	type DateRange,
	DateRangePicker,
} from "@/components/date-range-picker";
import { TabBar } from "@/components/tab-bar";
import { FreedomView } from "@/components/wealth/freedom";
import { RunwayView } from "@/components/wealth/runway";
import { useMoney } from "@/lib/currency";
import { haptics } from "@/lib/haptics";
import { usePreference } from "@/lib/preferences";
import { orpc } from "@/utils/orpc";

const COVERED = "var(--covered)";
const UNCOVERED = "var(--uncovered)";

/** signed one-decimal percent, e.g. +10.5% / −35.1% */
function signedPct(r: number | null | undefined): string {
	if (r == null) return "—";
	const v = r * 100;
	return `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}%`;
}

/** compact axis label "Jan '24" */
function fmtAxis(iso: string): string {
	const d = new Date(iso);
	return d.toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
}

/** Net worth as `networth.today` computes it: what "Log" would save. */
type Today = {
	asOf: string;
	value: number;
	cashAsOf: string | null;
	cash: number;
	invested: number;
};

/**
 * The headline is what you are worth now, not what you last wrote down: the log only moves when someone
 * presses a button, so on its own it goes stale without saying so. Everything on the card (growth, chart,
 * runway, freedom) runs to that live number; only the table below lists the saved entries alone. A date range
 * that ended before today has no "now" in it, and shows its own last entry with the date.
 */
export function NetWorthOverTime() {
	const q = useQuery(orpc.networth.list.queryOptions());
	const live = useQuery(orpc.networth.today.queryOptions());
	const m = useMoney();
	const isPhone = useIsPhone();
	const [range, setRange] = useState<DateRange>({});
	const [mode, setMode] = usePreference("wealth.chartMode");
	const s = q.data as NetworthSeries | undefined;
	const today = live.data as Today | undefined;

	if (q.isLoading || live.isLoading) {
		return <div className="h-72 animate-pulse rounded-2xl bg-muted/40" />;
	}
	if (!s || s.points.length === 0) {
		return <EmptyNetWorth today={today} />;
	}

	// filter to the selected range and recompute growth/CAGR so the whole card reflects the window
	const within = (asOf: string) =>
		(!range.from || asOf >= range.from) && (!range.to || asOf <= range.to);
	const logs = s.points
		.filter((p) => within(p.asOf))
		.map((p) => ({
			id: p.id,
			asOf: p.asOf,
			value: p.value,
			source: p.source,
			note: p.note,
		}));
	// The table measures each entry against the one really before it, which the range may have left out.
	const rows = s.points
		.map((point, i) => ({ point, prev: s.points[i - 1] }))
		.filter(({ point }) => within(point.asOf));
	// The device's day decides, because that is the day the range picker was resolved on.
	const now = today && within(todayISODate()) ? today : undefined;
	const view = now
		? networthSeries(withToday(logs, now))
		: networthSeries(logs);
	const hasPoints = view.points.length > 0;
	const up = (view.cagr ?? 0) >= 0;
	const accent = up ? COVERED : UNCOVERED;

	return (
		<section className="flex flex-col gap-6">
			<div className="flex flex-wrap items-end justify-between gap-4">
				<div>
					<p className="text-muted-foreground text-xs uppercase tracking-[0.2em] md:text-[0.65rem]">
						{now || !hasPoints
							? "Net worth today"
							: `Net worth on ${formatDate(view.points.at(-1)?.asOf ?? "")}`}
					</p>
					<div className="mt-1 flex items-baseline gap-3">
						<span className="tnum font-display font-medium text-4xl leading-none">
							{hasPoints ? m.fmt(view.latest ?? 0) : "—"}
						</span>
						{view.cagr != null && (
							<span
								className="flex items-center gap-1 font-medium text-sm"
								style={{ color: accent }}
							>
								{up ? (
									<TrendingUp className="size-4" />
								) : (
									<TrendingDown className="size-4" />
								)}
								{signedPct(view.cagr)}
								<span className="text-muted-foreground text-xs">/yr</span>
							</span>
						)}
					</div>
					{view.change != null && view.points.length > 1 && (
						<p className="mt-1 text-muted-foreground text-sm">
							<span className="tnum text-foreground/70">
								{view.change >= 0 ? "+" : "−"}
								{m.fmtc(Math.abs(view.change))}
							</span>{" "}
							since {formatDate(view.points[0]?.asOf ?? "")} · compounded
							annually
						</p>
					)}
					{now && <SinceLastLog today={now} last={s.points.at(-1)} />}
				</div>
				{!isPhone && (
					<div className="flex flex-col items-end gap-2">
						<Controls today={today} last={s.points.at(-1)} />
						<div className="flex items-center gap-2">
							<ModeSwitch mode={mode} onChange={setMode} />
							<DateRangePicker defaultPreset="last-12m" onChange={setRange} />
						</div>
					</div>
				)}
			</div>

			{/* On a phone the actions sit under the number rather than beside it: there is no "beside" at 390px,
			    and logging is what you came here to do, so it gets a full-width thumb target. */}
			{isPhone && (
				<div className="-mt-2 flex flex-col gap-3">
					<PhoneControls today={today} last={s.points.at(-1)} />
					<TabBar
						tabs={MODE_TABS}
						active={mode}
						onSelect={setMode}
						className="w-full"
					/>
					<DateRangePicker defaultPreset="last-12m" onChange={setRange} />
				</div>
			)}

			{/* Runway and Freedom look forward from today, so they need no entry in the range. History does. */}
			{mode === "runway" && hasPoints ? (
				<RunwayView points={view.points} />
			) : mode === "freedom" && hasPoints ? (
				<FreedomView points={view.points} />
			) : logs.length > 0 ? (
				<NetWorthChart points={view.points} />
			) : (
				<p className="rounded-xl border border-border border-dashed px-6 py-10 text-center text-muted-foreground text-sm">
					No net-worth entries in this range.
				</p>
			)}
			{rows.length > 0 && <NetWorthLog rows={rows} />}
		</section>
	);
}

/** Is today's entry already in the log at the value the page is showing? Then there is nothing to log. */
const isLogged = (today: Today, last: NetworthPoint | undefined) =>
	last != null && !withToday([last], today).some((p) => p.live);

/** What moved since the last entry, and what today's number is made of, including how old its bank leg is. */
function SinceLastLog({
	today,
	last,
}: {
	today: Today;
	last: NetworthPoint | undefined;
}) {
	const m = useMoney();
	const diff = last ? today.value - last.value : 0;
	return (
		<div className="text-muted-foreground text-sm">
			{last && !isLogged(today, last) && (
				<p>
					<span
						className="tnum"
						style={{ color: diff >= 0 ? COVERED : UNCOVERED }}
					>
						{diff >= 0 ? "+" : "−"}
						{m.fmt(Math.abs(diff))}
					</span>{" "}
					since your last log, {formatDate(last.asOf)}
				</p>
			)}
			<p>
				Holdings <span className="tnum">{m.fmt(today.invested)}</span>
				{today.cashAsOf && (
					<>
						{" "}
						+ bank <span className="tnum">{m.fmt(today.cash)}</span>{" "}
						<span className="whitespace-nowrap">
							({formatDate(today.cashAsOf)})
						</span>
					</>
				)}
			</p>
		</div>
	);
}

type Mode = "history" | "runway" | "freedom";

const MODE_TABS = [
	{ key: "history", label: "History" },
	{ key: "runway", label: "Runway" },
	{ key: "freedom", label: "Freedom" },
] as const satisfies readonly { key: Mode; label: string }[];

/**
 * Where the chart looks: back at what happened, forward at the money draining, or forward at it growing
 * past the point of needing to.
 */
function ModeSwitch({
	mode,
	onChange,
}: {
	mode: Mode;
	onChange: (m: Mode) => void;
}) {
	return (
		<div className="flex gap-1 rounded-full bg-muted/50 p-1 text-xs">
			{MODE_TABS.map(({ key: k, label }) => (
				<button
					key={k}
					type="button"
					onClick={() => onChange(k)}
					className={`rounded-full px-3 py-1 transition-colors ${
						mode === k
							? "bg-background font-medium shadow-sm"
							: "text-muted-foreground hover:text-foreground"
					}`}
				>
					{label}
				</button>
			))}
		</div>
	);
}

type ChartDatum = {
	asOf: string;
	/** epoch ms — the x position, so spacing is proportional to real elapsed time */
	t: number;
	value: number;
	/** the saved line: every logged point */
	logged: number | null;
	/** the dashed line, from the last saved point to today's unsaved one; only those two have it */
	pending: number | null;
	/** today's value, not in the log yet */
	live: boolean;
	growthPct: number | null;
};

function NetWorthChart({ points }: { points: NetworthPoint[] }) {
	const m = useMoney();
	// 12px is the phone's type floor; desktop keeps its 11px axis.
	const tick = {
		fontSize: useIsPhone() ? 12 : 11,
		fill: "var(--muted-foreground)",
	};
	const live = points.at(-1)?.live ? points.at(-1) : undefined;
	const data: ChartDatum[] = points.map((p, i) => ({
		asOf: p.asOf,
		t: new Date(p.asOf).getTime(),
		value: p.value,
		logged: p.live ? null : p.value,
		pending: live && i >= points.length - 2 ? p.value : null,
		live: p.live === true,
		// No bar for today: a few days' drift, annualised, is a tower that vanishes on the next visit.
		growthPct: p.growth == null || p.live ? null : p.growth * 100,
	}));
	const prev = points.at(-2);
	const pendingTone =
		live && prev && live.value < prev.value ? UNCOVERED : COVERED;

	return (
		<div className="h-72 w-full">
			<ResponsiveContainer width="100%" height="100%">
				<ComposedChart
					data={data}
					margin={{ top: 8, right: 8, bottom: 4, left: 8 }}
				>
					<defs>
						<linearGradient id="nwFill" x1="0" y1="0" x2="0" y2="1">
							<stop offset="0%" stopColor={COVERED} stopOpacity={0.28} />
							<stop offset="100%" stopColor={COVERED} stopOpacity={0.02} />
						</linearGradient>
					</defs>
					<XAxis
						dataKey="t"
						type="number"
						scale="time"
						domain={["dataMin", "dataMax"]}
						tickFormatter={(v: number) => fmtAxis(new Date(v).toISOString())}
						tick={tick}
						tickLine={false}
						axisLine={{ stroke: "var(--border)" }}
						minTickGap={40}
					/>
					<YAxis
						yAxisId="value"
						tickFormatter={(v: number) => m.fmtc(v)}
						tick={tick}
						tickLine={false}
						axisLine={false}
						width={52}
						domain={[0, "dataMax"]}
					/>
					<YAxis
						yAxisId="growth"
						orientation="right"
						tickFormatter={(v: number) => `${Math.round(v)}%`}
						tick={tick}
						tickLine={false}
						axisLine={false}
						width={40}
					/>
					<ReferenceLine yAxisId="growth" y={0} stroke="var(--border)" />
					<Tooltip
						cursor={{ stroke: "var(--border)" }}
						isAnimationActive={false}
						content={<NetWorthTip fmt={m.fmt} />}
					/>
					<Bar yAxisId="growth" dataKey="growthPct" barSize={14} radius={2}>
						{data.map((d) => (
							<Cell
								key={d.asOf}
								fill={(d.growthPct ?? 0) >= 0 ? COVERED : UNCOVERED}
								fillOpacity={0.55}
							/>
						))}
					</Bar>
					<Area
						yAxisId="value"
						type="monotone"
						dataKey="logged"
						stroke={COVERED}
						strokeWidth={2}
						fill="url(#nwFill)"
						isAnimationActive={false}
						dot={false}
						activeDot={{ r: 4, fill: COVERED }}
					/>
					<Area
						yAxisId="value"
						type="linear"
						dataKey="pending"
						stroke={pendingTone}
						strokeWidth={2}
						strokeDasharray="4 4"
						fill="none"
						isAnimationActive={false}
						dot={false}
						activeDot={false}
					/>
					{live && (
						<ReferenceDot
							yAxisId="value"
							x={new Date(live.asOf).getTime()}
							y={live.value}
							r={4.5}
							fill="var(--background)"
							stroke={pendingTone}
							strokeWidth={2}
						/>
					)}
				</ComposedChart>
			</ResponsiveContainer>
		</div>
	);
}

function NetWorthTip({
	active,
	payload,
	fmt,
}: {
	active?: boolean;
	payload?: { payload: ChartDatum }[];
	fmt: (inr: number) => string;
}) {
	if (!active || !payload?.length) return null;
	const d = payload[0]?.payload;
	if (!d) return null;
	const up = (d.growthPct ?? 0) >= 0;
	return (
		<div className="rounded-lg border border-border bg-popover px-3 py-2 text-popover-foreground shadow-md">
			<p className="font-medium text-sm">{formatDate(d.asOf)}</p>
			<p className="tnum mt-0.5 text-sm">{fmt(d.value)}</p>
			{d.live && (
				<p className="text-muted-foreground text-xs">Today, not logged yet</p>
			)}
			{d.growthPct != null && (
				<p className="tnum text-xs" style={{ color: up ? COVERED : UNCOVERED }}>
					{signedPct(d.growthPct / 100)} annualised
				</p>
			)}
		</div>
	);
}

/** An entry and the one before it in the whole log, which is what its change is measured from. */
type LogRow = { point: NetworthPoint; prev: NetworthPoint | undefined };

const toneOf = (n: number | null) =>
	n == null ? "var(--muted-foreground)" : n >= 0 ? COVERED : UNCOVERED;

/** "+₹39,648" / "−₹8,000", or a dash when there is nothing before it to compare with. */
function signed(n: number | null, fmt: (inr: number) => string): string {
	if (n == null) return "—";
	return `${n >= 0 ? "+" : "−"}${fmt(Math.abs(n))}`;
}

const daysLabel = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** Computed entries are the norm, so it is the hand-typed one that gets a tag. */
function ByHand({ point }: { point: NetworthPoint }) {
	if (point.source === "computed") return null;
	return (
		<span className="shrink-0 whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-muted-foreground text-xs md:text-[0.6rem]">
			by hand
		</span>
	);
}

/**
 * What an entry was made of, and what each part did since the entry before. Changes need a breakdown on both
 * entries; the first one ever saved has only sizes.
 */
function Breakdown({ row }: { row: LogRow }) {
	const m = useMoney();
	const parts = partChanges(row.point.breakdown ?? [], row.prev?.breakdown);
	return (
		<ul className="grid @lg:grid-cols-2 grid-cols-1 gap-x-8 gap-y-1.5 text-sm md:text-xs">
			{parts.map((p) => (
				<li
					key={`${p.kind}:${p.name}`}
					className="flex items-baseline justify-between gap-3"
				>
					<span className="min-w-0 truncate text-muted-foreground">
						{p.name}
					</span>
					<span className="tnum flex shrink-0 gap-3">
						{p.change != null && Math.abs(p.change) >= 1 && (
							<span style={{ color: toneOf(p.change) }}>
								{signed(p.change, m.fmt)}
							</span>
						)}
						<span className="min-w-20 text-right md:min-w-16">
							{m.fmt(p.value)}
						</span>
					</span>
				</li>
			))}
		</ul>
	);
}

/**
 * The columns, dropped from the least telling up as the card narrows (the sidebar leaves a small desktop
 * window about 460px): growth and the pace bar first, then pace. The delete track is `auto` so an armed row
 * can grow.
 */
const LOG_GRID =
	"grid grid-cols-[minmax(0,1fr)_5.5rem_6rem_auto] items-center gap-3 @lg:grid-cols-[minmax(0,1fr)_5.5rem_6rem_6.5rem_auto] @2xl:grid-cols-[minmax(0,1fr)_7rem_7.5rem_11.5rem_5.5rem_auto]";

function NetWorthLog({ rows: chronological }: { rows: LogRow[] }) {
	const isPhone = useIsPhone();
	// newest first — a log reads top-down from "now"
	const rows = [...chronological].reverse();

	if (isPhone) return <PhoneLog rows={rows} />;

	const maxPace = Math.max(1, ...rows.map((r) => Math.abs(r.point.pace ?? 0)));
	return (
		<div className="@container overflow-hidden rounded-xl border border-border">
			<div
				className={`${LOG_GRID} border-border border-b bg-muted/30 px-4 py-2 text-right text-[0.65rem] text-muted-foreground uppercase tracking-[0.15em]`}
			>
				<span className="text-left">Date</span>
				<span>Value</span>
				<span className="whitespace-nowrap">Change</span>
				<span className="@lg:block hidden whitespace-nowrap">Pace /mo</span>
				<span className="@2xl:block hidden whitespace-nowrap">Growth /yr</span>
				{/* Reserves the delete column's idle width. */}
				<span className="w-6" />
			</div>
			<ul className="max-h-[28rem] divide-y divide-border overflow-y-auto">
				{rows.map((row) => (
					<DesktopLogRow key={row.point.asOf} row={row} maxPace={maxPace} />
				))}
			</ul>
		</div>
	);
}

function DesktopLogRow({ row, maxPace }: { row: LogRow; maxPace: number }) {
	const qc = useQueryClient();
	const m = useMoney();
	const [open, setOpen] = useState(false);
	const remove = useMutation({
		...orpc.networth.remove.mutationOptions(),
		onSuccess: () => qc.invalidateQueries(),
	});
	const p = row.point;
	const date = (
		<>
			<span className="tnum whitespace-nowrap">{formatDate(p.asOf)}</span>
			<ByHand point={p} />
		</>
	);
	return (
		<li className="text-sm hover:bg-secondary/20">
			<div className={`${LOG_GRID} relative px-4 py-2 text-right`}>
				{/* The chevron's track is reserved on every row, so dates line up whether or not a row opens. The
				    button's hit area is stretched over the row; the delete sits above it. */}
				{p.breakdown ? (
					<button
						type="button"
						onClick={() => setOpen((o) => !o)}
						aria-expanded={open}
						title="What it was made of"
						className="flex min-w-0 cursor-pointer items-center gap-2 text-left after:absolute after:inset-0"
					>
						<ChevronRight
							className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
						/>
						{date}
					</button>
				) : (
					<span className="flex min-w-0 items-center gap-2 pl-[1.375rem] text-left">
						{date}
					</span>
				)}
				<span className="tnum">{m.fmt(p.value)}</span>
				<span className="flex flex-col">
					<span className="tnum" style={{ color: toneOf(p.change) }}>
						{signed(p.change, m.fmt)}
					</span>
					{p.days != null && (
						<span className="tnum text-muted-foreground text-xs">
							{daysLabel(p.days)}
						</span>
					)}
				</span>
				<span className="@lg:flex hidden items-center justify-end gap-2.5">
					<span className="tnum">{signed(p.pace, m.fmt)}</span>
					<span className="@2xl:block hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted/60">
						<span
							className="block h-full rounded-full"
							style={{
								width: `${(Math.abs(p.pace ?? 0) / maxPace) * 100}%`,
								background: toneOf(p.pace),
							}}
						/>
					</span>
				</span>
				<span className="tnum @2xl:block hidden text-muted-foreground">
					{signedPct(p.growth)}
				</span>
				{/* Always visible, not hover-revealed: it's the row's only action, and hover-reveal is
				    unreachable on touch. Safe to leave on screen because it takes two taps. */}
				<span className="relative">
					<ArmedDelete
						size="icon-xs"
						title={`Delete ${formatDate(p.asOf)}`}
						onConfirm={() => p.id != null && remove.mutate({ id: p.id })}
					/>
				</span>
			</div>
			{open && p.breakdown && (
				<div className="mr-4 mb-3 ml-[1.375rem] border-border border-l pl-4">
					<Breakdown row={row} />
				</div>
			)}
		</li>
	);
}

/** What the log button needs: today's number, and the newest entry to compare it with. */
type LogState = { today?: Today; last?: NetworthPoint };

/**
 * The log button's words. It names the amount it will save, says so when today is already in, and calls
 * replacing an entry made earlier today an update. Without a live number it can only offer to work one out.
 */
function useLogLabel({ today, last }: LogState): {
	label: string;
	done: boolean;
} {
	const m = useMoney();
	if (!today) return { label: "Log today", done: false };
	if (isLogged(today, last)) return { label: "Logged today", done: true };
	const verb = last && last.asOf >= today.asOf ? "Update to" : "Log";
	return { label: `${verb} ${m.fmt(today.value)}`, done: false };
}

/**
 * "Log today" and "Add entry", shared by the desktop controls and the phone ones so the two can't disagree
 * about what a valid entry is.
 */
function useEntryForm() {
	const qc = useQueryClient();
	const invalidate = () => qc.invalidateQueries();
	const [open, setOpen] = useState(false);
	const [date, setDate] = useState<string | null>("");
	const [value, setValue] = useState("");

	const logToday = useMutation({
		...orpc.networth.logToday.mutationOptions(),
		onSuccess: invalidate,
	});
	const add = useMutation({
		...orpc.networth.add.mutationOptions(),
		onSuccess: () => {
			invalidate();
			setOpen(false);
			setDate("");
			setValue("");
		},
	});

	const parsed = Number(value.replace(/,/g, ""));
	const valid =
		!!date && value.trim() !== "" && Number.isFinite(parsed) && parsed >= 0;
	const submit = (onDone?: () => void) => {
		const v = Number(value.replace(/,/g, ""));
		if (!date || !Number.isFinite(v) || v < 0) return;
		add.mutate({ asOf: date, value: v }, { onSuccess: onDone });
	};

	return {
		open,
		setOpen,
		date,
		setDate,
		value,
		setValue,
		valid,
		logToday,
		add,
		submit,
	};
}

function Controls(state: LogState) {
	const log = useLogLabel(state);
	const {
		open,
		setOpen,
		date,
		setDate,
		value,
		setValue,
		logToday,
		add,
		submit,
	} = useEntryForm();

	return (
		<div className="flex flex-col items-end gap-2">
			<div className="flex gap-2">
				<button
					type="button"
					onClick={() => logToday.mutate(undefined)}
					disabled={logToday.isPending || log.done}
					className="tnum rounded-full border border-border px-3.5 py-1.5 font-medium text-xs transition-colors hover:bg-secondary disabled:opacity-50"
				>
					{logToday.isPending ? "Logging…" : log.label}
				</button>
				<button
					type="button"
					onClick={() => setOpen((o) => !o)}
					className="flex items-center gap-1 rounded-full border border-border px-3.5 py-1.5 font-medium text-xs transition-colors hover:bg-secondary"
				>
					<Plus className="size-3.5" /> Add entry
				</button>
			</div>
			{open && (
				<div className="flex items-center gap-2 rounded-lg border border-border bg-card/60 p-2">
					<DateInput
						aria-label="Date"
						value={date}
						onChange={setDate}
						max={todayISODate()}
						className="w-36"
						inputClassName="h-auto rounded-md border-border bg-background py-1 text-sm md:text-sm"
					/>
					<input
						type="text"
						inputMode="numeric"
						placeholder="₹ value"
						value={value}
						onChange={(e) => setValue(e.target.value)}
						onKeyDown={(e) => e.key === "Enter" && submit()}
						className="tnum w-32 rounded-md border border-border bg-background px-2 py-1 text-sm"
					/>
					<button
						type="button"
						onClick={() => submit()}
						disabled={add.isPending}
						className="rounded-md bg-foreground px-3 py-1 font-medium text-background text-sm disabled:opacity-50"
					>
						Save
					</button>
				</div>
			)}
		</div>
	);
}

/**
 * The phone's version of the controls. Logging today is the screen's one primary action, so it is a full,
 * filled button; a back-dated entry is the rarer secondary, and its form opens in a sheet instead of
 * unfolding inline where the keyboard would cover it.
 */
function PhoneControls(state: LogState) {
	const f = useEntryForm();
	const log = useLogLabel(state);
	return (
		<>
			<div className="flex gap-2">
				<Button
					size="lg"
					className="tnum h-12 flex-1 rounded-xl text-base"
					onClick={() =>
						f.logToday.mutate(undefined, { onSuccess: () => haptics.saved() })
					}
					disabled={f.logToday.isPending || log.done}
				>
					{f.logToday.isPending ? "Logging…" : log.label}
				</Button>
				<Button
					size="lg"
					variant="secondary"
					className="h-12 rounded-xl px-4 text-base"
					onClick={() => f.setOpen(true)}
				>
					<Plus className="size-4" /> Add entry
				</Button>
			</div>
			<Sheet
				open={f.open}
				onOpenChange={f.setOpen}
				title="Add an entry"
				description="A net-worth point for a past date. An entry on a date that already has one replaces it."
				footer={
					<Button
						size="lg"
						className="h-12 w-full rounded-xl text-base"
						disabled={!f.valid || f.add.isPending}
						onClick={() => f.submit(() => haptics.saved())}
					>
						{f.add.isPending ? "Saving…" : "Save entry"}
					</Button>
				}
			>
				<EntryField label="Date">
					<DateInput
						aria-label="Date"
						value={f.date}
						onChange={f.setDate}
						max={todayISODate()}
						inputClassName="h-12 rounded-xl text-base md:text-base"
					/>
				</EntryField>
				<EntryField label="Net worth">
					<ValueInput
						value={f.value}
						onChange={f.setValue}
						onEnter={() => f.submit(() => haptics.saved())}
					/>
				</EntryField>
			</Sheet>
		</>
	);
}

function EntryField({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1.5">
			<span className="text-muted-foreground text-sm">{label}</span>
			{children}
		</div>
	);
}

/** 16px so iOS doesn't zoom into it, decimal keypad, rupee sign outside the value so it never gets parsed. */
function ValueInput({
	value,
	onChange,
	onEnter,
}: {
	value: string;
	onChange: (v: string) => void;
	onEnter: () => void;
}) {
	return (
		<label className="flex h-12 items-center gap-2 rounded-xl border border-input px-3 focus-within:border-ring dark:bg-input/30">
			<span className="text-muted-foreground">₹</span>
			<input
				type="text"
				inputMode="decimal"
				enterKeyHint="done"
				placeholder="0"
				aria-label="Net worth, rupees"
				value={value}
				onChange={(e) => onChange(e.target.value)}
				onKeyDown={(e) => e.key === "Enter" && onEnter()}
				className="tnum h-full min-w-0 flex-1 bg-transparent text-base outline-none"
			/>
		</label>
	);
}

/** Rows shown before "Show all": enough to see the recent trend without burying the holdings below. */
const PHONE_LOG_ROWS = 6;

/**
 * The log as phone list rows: date and pace on the left, value and change on the right, the whole row a target.
 * The delete lives in the row's sheet, not on the row, so a 24px trash icon isn't sitting under the thumb on
 * every line of a scrolling list.
 */
function PhoneLog({ rows }: { rows: LogRow[] }) {
	const m = useMoney();
	const [all, setAll] = useState(false);
	const [openAsOf, setOpenAsOf] = useState<string | null>(null);
	const shown = all ? rows : rows.slice(0, PHONE_LOG_ROWS);
	const selected = rows.find((r) => r.point.asOf === openAsOf) ?? null;

	return (
		<div className="overflow-hidden rounded-2xl border border-border">
			<ul className="divide-y divide-border">
				{shown.map(({ point: p }) => (
					<li key={p.asOf}>
						<button
							type="button"
							onClick={() => setOpenAsOf(p.asOf)}
							className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-secondary/60"
						>
							<span className="flex min-w-0 flex-1 flex-col">
								<span className="flex items-center gap-2">
									<span className="tnum">{formatDate(p.asOf)}</span>
									<ByHand point={p} />
								</span>
								{p.days != null && p.pace != null && (
									<span className="tnum truncate text-muted-foreground text-xs">
										{daysLabel(p.days)} · {signed(p.pace, m.fmtc)}/mo
									</span>
								)}
							</span>
							<span className="flex shrink-0 flex-col items-end">
								<span className="tnum font-medium">{m.fmt(p.value)}</span>
								<span
									className="tnum text-xs"
									style={{ color: toneOf(p.change) }}
								>
									{signed(p.change, m.fmt)}
								</span>
							</span>
						</button>
					</li>
				))}
			</ul>
			{rows.length > PHONE_LOG_ROWS && (
				<button
					type="button"
					onClick={() => setAll((a) => !a)}
					className="flex min-h-12 w-full items-center justify-center gap-1.5 border-border border-t text-muted-foreground text-sm active:bg-secondary/60"
				>
					{all ? "Show fewer" : `Show all ${rows.length} entries`}
					<ChevronDown
						className={`size-4 transition-transform ${all ? "rotate-180" : ""}`}
					/>
				</button>
			)}
			<EntrySheet
				row={selected}
				onOpenChange={(o) => !o && setOpenAsOf(null)}
			/>
		</div>
	);
}

/** One entry: what it is and was made of, a correction of its value, and the two-tap delete. */
function EntrySheet({
	row,
	onOpenChange,
}: {
	row: LogRow | null;
	onOpenChange: (open: boolean) => void;
}) {
	const qc = useQueryClient();
	const m = useMoney();
	const [value, setValue] = useState("");
	// Keep the last point on screen while the sheet animates shut, rather than blanking it mid-swipe. Keyed
	// on date and value, not identity: the series is rebuilt every render, and a background refetch must not
	// wipe a correction you're halfway through typing.
	const [last, setLast] = useState<LogRow | null>(null);
	if (
		row &&
		(row.point.asOf !== last?.point.asOf ||
			row.point.value !== last.point.value)
	) {
		setLast(row);
		setValue(String(row.point.value));
	}
	const close = () => onOpenChange(false);
	const remove = useMutation({
		...orpc.networth.remove.mutationOptions(),
		onSuccess: () => {
			qc.invalidateQueries();
			close();
		},
	});
	// `add` upserts on the date, so saving here corrects this entry rather than adding a second one.
	const correct = useMutation({
		...orpc.networth.add.mutationOptions(),
		onSuccess: () => {
			haptics.saved();
			qc.invalidateQueries();
			close();
		},
	});

	const shown = row ?? last;
	const p = shown?.point;
	const v = Number(value.replace(/,/g, ""));
	const changed =
		p != null &&
		value.trim() !== "" &&
		Number.isFinite(v) &&
		v >= 0 &&
		v !== p.value;
	const save = () => {
		if (!p || !changed) return;
		// A hand-corrected point is a manual one; the auto note would no longer describe it.
		correct.mutate({
			asOf: p.asOf,
			value: v,
			note: p.source === "manual" ? (p.note ?? undefined) : undefined,
		});
	};

	return (
		<Sheet
			open={row != null}
			onOpenChange={onOpenChange}
			title={p ? formatDate(p.asOf) : ""}
			description={
				p?.source === "computed"
					? "Logged automatically: cash on hand plus every holding's current value."
					: "Entered by hand."
			}
		>
			{shown && p && (
				<>
					<div className="flex items-baseline justify-between gap-3">
						<span className="tnum font-display font-medium text-4xl leading-none">
							{m.fmt(p.value)}
						</span>
						<span className="tnum text-sm" style={{ color: toneOf(p.change) }}>
							{p.change == null ? "first entry" : signed(p.change, m.fmt)}
						</span>
					</div>
					{p.days != null && p.pace != null && (
						<p className="text-muted-foreground text-sm">
							Over the {daysLabel(p.days)} since the previous entry:{" "}
							<span className="tnum whitespace-nowrap">
								{signed(p.pace, m.fmt)}
							</span>{" "}
							a month, or{" "}
							<span className="tnum whitespace-nowrap">
								{signedPct(p.growth)}
							</span>{" "}
							a year.
						</p>
					)}
					{p.breakdown && (
						<div className="@container mt-2 border-border border-t pt-4">
							<Breakdown row={shown} />
						</div>
					)}
					{p.note && p.source === "manual" && (
						<p className="text-muted-foreground text-sm">{p.note}</p>
					)}

					<div className="mt-2 flex flex-col gap-2 border-border border-t pt-4">
						<span className="text-muted-foreground text-sm">
							Correct the value
						</span>
						<div className="flex gap-2">
							<div className="min-w-0 flex-1">
								<ValueInput value={value} onChange={setValue} onEnter={save} />
							</div>
							<Button
								size="lg"
								className="h-12 rounded-xl px-5 text-base"
								disabled={!changed || correct.isPending}
								onClick={save}
							>
								Save
							</Button>
						</div>
					</div>

					<div className="mt-2 border-border border-t pt-4">
						<ArmedDelete
							size="sm"
							label="Delete entry"
							title={`Delete ${formatDate(p.asOf)}`}
							disabled={remove.isPending || p.id == null}
							onConfirm={() => p.id != null && remove.mutate({ id: p.id })}
							className="h-12 w-full rounded-xl text-base"
						/>
					</div>
				</>
			)}
		</Sheet>
	);
}

function EmptyNetWorth({ today }: { today: Today | undefined }) {
	const qc = useQueryClient();
	const m = useMoney();
	const logToday = useMutation({
		...orpc.networth.logToday.mutationOptions(),
		onSuccess: () => qc.invalidateQueries(),
	});
	return (
		<section className="flex flex-col items-start gap-4 rounded-2xl border border-border border-dashed px-8 py-14 max-md:px-5 max-md:py-10">
			<p className="font-display font-medium text-xl">No net-worth log yet</p>
			<p className="max-w-md text-muted-foreground text-sm">
				Log a point to start the trend — each new point shows the annualised
				growth since the last. It adds up your bank balance and every holding's
				current value for you.
			</p>
			<button
				type="button"
				onClick={() => logToday.mutate(undefined)}
				disabled={logToday.isPending}
				className="rounded-lg bg-foreground px-4 py-2 font-medium text-background text-sm disabled:opacity-50 max-md:h-12 max-md:w-full max-md:rounded-xl max-md:text-base"
			>
				{logToday.isPending
					? "Logging…"
					: today && today.value > 0
						? `Log today's net worth, ${m.fmt(today.value)}`
						: "Log today's net worth"}
			</button>
		</section>
	);
}
