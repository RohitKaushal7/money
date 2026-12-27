import {
	aboutRupees,
	type ForecastPerson,
	formatDate,
	TAX_YEARS,
} from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Input } from "@money/ui/components/input";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Check, ChevronRight, FileUp, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { DateInput } from "@/components/date-input";
import { FIELD, numeric } from "@/components/plan/item-sheet";
import { useMoney } from "@/lib/currency";
import { haptics } from "@/lib/haptics";
import { dayOf } from "@/lib/official-view";
import {
	causes,
	likelyBy,
	maturingSoon,
	openItems,
	type Tab,
	whenToPay,
} from "@/lib/tax-page";
import { roomState } from "@/lib/tax-view";
import { type client, orpc } from "@/utils/orpc";
import { AmountRow, Ends, Meter, SplitBar } from "./bars";
import { AddSalaryLink, BasisNote } from "./parts";

type Official = Awaited<ReturnType<typeof client.taxFiles.official>>;
type Forecast = Awaited<ReturnType<typeof client.tax.forecast>>;

/** Go to another tab, with whatever it should open on. */
export type Go = (
	tab: Tab,
	at?: {
		who?: string;
		tick?: string[];
		toWhom?: string;
		sort?: "maturing";
		addPerson?: boolean;
	},
) => void;

/** What the owner still owes this year, by when and why; everything else on it is a way into another tab. */
export function Overview({
	fy,
	today,
	onGo,
	onImport,
}: {
	fy: string;
	today: string;
	onGo: Go;
	onImport: () => void;
}) {
	const official = useQuery(
		orpc.taxFiles.official.queryOptions({ input: { fy, personId: null } }),
	);
	const forecast = useQuery(orpc.tax.forecast.queryOptions({ input: {} }));
	const o = official.data;
	const f = forecast.data;
	// Each part stands on what it needs, so one that is slow or fails leaves the rest.
	const others = f?.people.filter((p) => p.id !== null) ?? [];
	return (
		<div className="flex flex-col gap-8">
			{f && <BasisNote f={f} />}
			{o && f ? (
				<Headline o={o} f={f} today={today} onGo={onGo} onImport={onImport} />
			) : (
				<Missing
					what="What is left to pay"
					error={official.error ?? forecast.error}
				/>
			)}
			<div className="grid gap-3 md:grid-cols-2">
				{f ? (
					<>
						<Causes o={o} f={f} onGo={onGo} />
						<Room
							people={others}
							// without a salary the saving can't be known
							mine={f.salary === null ? undefined : f.people[0]}
							today={today}
							onGo={onGo}
						/>
					</>
				) : (
					<Missing what="Your holdings" error={forecast.error} />
				)}
				{o ? (
					<Checks
						o={o}
						fy={fy}
						people={others}
						onGo={onGo}
						onImport={onImport}
					/>
				) : (
					<Missing what="The checks" error={official.error} />
				)}
				<Regime fy={fy} onGo={onGo} />
			</div>
		</div>
	);
}

/** A part that isn't there: still coming, or failed and saying so. */
function Missing({ what, error }: { what: string; error: Error | null }) {
	return (
		<p
			role={error ? "alert" : undefined}
			className={`rounded-2xl border border-border border-dashed px-4 py-4 text-sm ${error ? "" : "text-muted-foreground"}`}
		>
			{error ? `${what} couldn't be loaded: ${error.message}` : "Loading…"}
		</p>
	);
}

/** A card that is one big way into a tab. */
export function CardLink({
	title,
	to,
	onClick,
	children,
}: {
	title: string;
	to: string;
	onClick: () => void;
	children?: ReactNode;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			className="flex cursor-pointer flex-col gap-3 rounded-2xl border border-border bg-card px-4 py-4 text-left transition-colors hover:border-foreground/25 active:bg-secondary/50"
		>
			<span className="flex w-full items-baseline justify-between gap-3">
				<span className="font-medium">{title}</span>
				<span className="flex shrink-0 items-center text-muted-foreground text-sm">
					{to}
					<ChevronRight className="size-4" aria-hidden="true" />
				</span>
			</span>
			{children}
		</button>
	);
}

const BIG =
	"tnum font-display font-medium text-[clamp(2.9rem,13vw,4.75rem)] leading-none tracking-tight";

/** The unpaid colour, brought toward the text's: on its own it is too faint to read on the light page. */
const OWED = "color-mix(in oklab, var(--uncovered) 68%, var(--foreground))";

function Headline({
	o,
	f,
	today,
	onGo,
	onImport,
}: {
	o: Official;
	f: Forecast;
	today: string;
	onGo: Go;
	onImport: () => void;
}) {
	const { fmt } = useMoney();
	const [paying, setPaying] = useState(false);
	const { cover } = o;
	const { tax: adds = 0, taxable = 0 } = f.people[0] ?? {};

	if (!cover || (!o.files.ais && cover.paid === 0)) {
		const tax = cover?.tax ?? adds;
		return (
			<section className="flex flex-col gap-3">
				{tax < 1 ? (
					<p className="font-display font-medium text-2xl">
						{taxable < 1
							? "Nothing you hold is taxed yet."
							: f.salary === null
								? `Your holdings bring in ${fmt(Math.round(taxable))} of taxable income a year.`
								: "No tax on what you hold this year."}
					</p>
				) : (
					<>
						<p className="text-muted-foreground">
							Tax your holdings add this year
						</p>
						<p className={BIG}>{fmt(Math.round(tax))}</p>
					</>
				)}
				{!cover ? (
					<p className="text-sm">
						<AddSalaryLink onClick={() => onGo("regime")} />{" "}
						{taxable < 1 ? "to be ready" : "to see the tax"}: it decides the
						rate.
					</p>
				) : (
					<div className="flex flex-wrap items-center gap-3">
						<span className="text-muted-foreground text-sm">
							Import your AIS to see what's already deducted.
						</span>
						<Button
							type="button"
							variant="outline"
							onClick={onImport}
							className="max-md:min-h-11"
						>
							<FileUp className="size-4" /> Import AIS
						</Button>
						{tax >= 1 && !paying && (
							<Button
								type="button"
								variant="ghost"
								onClick={() => setPaying(true)}
								className="max-md:min-h-11"
							>
								<Check className="size-4" /> I've paid some
							</Button>
						)}
					</div>
				)}
				{paying && (
					<PaidForm fy={o.fy} today={today} onDone={() => setPaying(false)} />
				)}
			</section>
		);
	}

	const left = Math.round(cover.left);
	const soon = likelyBy(o.figures?.likely ?? null, left);
	const when = whenToPay({ left, likely: soon?.more ?? null, today, fy: o.fy });
	return (
		<section className="flex flex-col gap-5">
			<div className="flex flex-col gap-3">
				{left > 0 ? (
					<>
						<p className="text-muted-foreground">
							Still to pay yourself this year
						</p>
						<p className={BIG} style={{ color: OWED }}>
							{fmt(left)}
						</p>
					</>
				) : (
					<p
						className="font-display font-medium text-4xl"
						style={{ color: "var(--covered)" }}
					>
						Nothing left to pay
					</p>
				)}
				<div className="flex flex-wrap items-center gap-2">
					{when && (
						<span
							className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-sm ${when.tone === "late" ? "bg-[var(--uncovered)]/20" : "bg-secondary"}`}
						>
							<CalendarClock className="size-4 shrink-0" aria-hidden="true" />
							<span>
								{when.text}
								{when.days !== undefined && (
									<span className="text-muted-foreground">
										{" · "}
										{when.days === 0
											? "today"
											: `${when.days} day${when.days === 1 ? "" : "s"}`}
									</span>
								)}
							</span>
						</span>
					)}
					{(left > 0 || cover.notes.length > 0) && !paying && (
						<Button
							type="button"
							variant="ghost"
							onClick={() => setPaying(true)}
							className="rounded-full max-md:min-h-11"
						>
							<Check className="size-4" /> I've paid some
						</Button>
					)}
				</div>
			</div>
			{paying && (
				<PaidForm fy={o.fy} today={today} onDone={() => setPaying(false)} />
			)}
			<SplitBar
				parts={[
					{
						label: "Deducted",
						value: cover.taken,
						text: fmt(Math.round(cover.taken)),
						tone: "paid",
					},
					{
						label: "Paid by you",
						value: cover.paid,
						text: fmt(Math.round(cover.paid)),
						tone: "you",
					},
					{
						label: "Likely by March",
						value: soon?.more ?? 0,
						text: `about ${fmt(soon?.more ?? 0)}`,
						tone: "likely",
					},
					{
						label: soon ? "Then left" : "Still to pay",
						value: left - (soon?.more ?? 0),
						text: soon ? `about ${fmt(soon.after)}` : fmt(left),
						tone: "left",
					},
				]}
			/>
			<PaidNotes notes={cover.notes} />
			{!o.files.ais && (
				<div className="flex flex-wrap items-center gap-3">
					<span className="text-pretty text-sm">
						Tax already deducted isn't in this. Your AIS has it.
					</span>
					<Button
						type="button"
						variant="outline"
						onClick={onImport}
						className="max-md:min-h-11"
					>
						<FileUp className="size-4" /> Import AIS
					</Button>
				</div>
			)}
			<p className="text-pretty text-muted-foreground text-xs">
				Of {fmt(Math.round(cover.tax))} tax on income besides your salary
				{o.files.ais?.reportedTo &&
					`, by the AIS to ${dayOf(o.files.ais.reportedTo)}`}
				. Leaves out tax on share and fund gains.
			</p>
		</section>
	);
}

function PaidForm({
	fy,
	today,
	onDone,
}: {
	fy: string;
	today: string;
	onDone: () => void;
}) {
	const qc = useQueryClient();
	const [amount, setAmount] = useState("");
	const [date, setDate] = useState<string | null>(today);
	const add = useMutation({
		...orpc.taxFiles.addPayment.mutationOptions(),
		onSuccess: () => {
			haptics.saved();
			qc.invalidateQueries();
			onDone();
		},
		onError: (e: Error) => toast.error(`Not saved: ${e.message}`),
	});
	const ok = Number(amount) > 0 && !!date;
	return (
		<form
			className="flex max-w-md flex-col gap-3 rounded-2xl border border-border bg-card p-4"
			onSubmit={(e) => {
				e.preventDefault();
				if (ok && !add.isPending)
					add.mutate({ fy, amount: Number(amount), date: date as string });
			}}
		>
			<div className="flex gap-2">
				<label
					htmlFor="tax-paid-amount"
					className="flex flex-1 flex-col gap-1 text-muted-foreground text-xs"
				>
					Tax you paid, ₹
					<Input
						id="tax-paid-amount"
						inputMode="decimal"
						value={amount}
						onChange={(e) => setAmount(numeric(e.target.value))}
						autoFocus
						className={`${FIELD} tnum`}
					/>
				</label>
				<div className="flex flex-1 flex-col gap-1 text-muted-foreground text-xs">
					On
					<DateInput
						value={date}
						onChange={setDate}
						min={`${fy.slice(2, 6)}-04-01`}
						max={today}
						aria-label="Date you paid"
						inputClassName={FIELD}
					/>
				</div>
			</div>
			<div className="flex justify-end gap-2">
				<Button
					type="button"
					variant="ghost"
					onClick={onDone}
					className="max-md:min-h-11"
				>
					Cancel
				</Button>
				<Button
					type="submit"
					disabled={!ok || add.isPending}
					className="max-md:min-h-11"
				>
					Save
				</Button>
			</div>
		</form>
	);
}

function PaidNotes({
	notes,
}: {
	notes: NonNullable<Official["cover"]>["notes"];
}) {
	const { fmt } = useMoney();
	const qc = useQueryClient();
	const remove = useMutation({
		...orpc.taxFiles.removePayment.mutationOptions(),
		onSuccess: () => qc.invalidateQueries(),
		onError: (e: Error) => toast.error(`Not removed: ${e.message}`),
	});
	if (notes.length === 0) return null;
	return (
		<ul className="flex flex-col text-sm">
			{notes.map((n) => (
				<li key={n.id} className="flex min-h-9 items-center gap-2">
					<span>
						You paid <span className="tnum">{fmt(n.amount)}</span> on{" "}
						{formatDate(n.date)}
						<span className="text-muted-foreground">
							{n.inAis ? " · now in the AIS" : " · not in the AIS yet"}
						</span>
					</span>
					<button
						type="button"
						disabled={remove.isPending}
						onClick={() => remove.mutate({ id: Number(n.id) })}
						aria-label={`Remove the payment of ${fmt(n.amount)}`}
						className="grid size-9 cursor-pointer place-items-center text-muted-foreground hover:text-foreground max-md:size-11"
					>
						<X className="size-4" />
					</button>
				</li>
			))}
		</ul>
	);
}

function Causes({
	o,
	f,
	onGo,
}: {
	o: Official | undefined;
	f: Forecast;
	onGo: Go;
}) {
	const { fmt } = useMoney();
	const rows = causes(f.people, o?.cover?.tax ?? null);
	if (rows.length === 0) return null;
	const max = Math.max(...rows.map((r) => r.tax));
	return (
		<CardLink
			title="Where it comes from"
			to="Holdings"
			onClick={() => onGo("holdings")}
		>
			<span className="flex w-full flex-col gap-2.5">
				{rows.map((r) => (
					<AmountRow
						key={r.key}
						label={r.label}
						value={r.tax}
						max={max}
						text={fmt(Math.round(r.tax))}
					/>
				))}
			</span>
		</CardLink>
	);
}

/** Room in other people's names: the two with the most. */
function Room({
	people,
	mine,
	today,
	onGo,
}: {
	people: ForecastPerson[];
	mine: ForecastPerson | undefined;
	today: string;
	onGo: Go;
}) {
	const own = people
		.filter(
			(p) =>
				p.relation !== "spouse" &&
				p.relation !== "sons_wife" &&
				p.relation !== "minor_child",
		)
		.sort((a, b) => (roomState(b)?.left ?? 0) - (roomState(a)?.left ?? 0))
		.slice(0, 2);
	if (people.length === 0)
		return (
			<CardLink
				title="Hold some in a family member's name?"
				to="Add"
				onClick={() => onGo("holdings", { addPerson: true })}
			>
				<span className="text-muted-foreground text-sm">
					Someone with little income may owe no tax on it.
				</span>
			</CardLink>
		);
	return own.map((p) => (
		<PersonRoom key={p.id} p={p} mine={mine} today={today} onGo={onGo} />
	));
}

function PersonRoom({
	p,
	mine,
	today,
	onGo,
}: {
	p: ForecastPerson;
	mine: ForecastPerson | undefined;
	today: string;
	onGo: Go;
}) {
	const { fmt } = useMoney();
	const room = roomState(p);
	const soon = maturingSoon(mine?.holdings ?? [], today);
	const tried = useQuery({
		...orpc.tax.forecast.queryOptions({
			input: {
				moves: soon.map((h) => ({
					holdingId: Number(h.id),
					ownerId: Number(p.id),
				})),
			},
		}),
		enabled: soon.length > 0,
	});
	if (!room) return null;
	const saving = Math.round(tried.data?.saving ?? 0);
	const worth = soon.length > 0 && saving >= 500;
	const last = soon.at(-1)?.maturityDate;
	return (
		<CardLink
			title={`Room in ${p.name}'s name`}
			to={worth ? "Try it" : "Holdings"}
			onClick={() =>
				onGo(
					"holdings",
					worth
						? {
								tick: soon.map((h) => h.id),
								toWhom: p.id ?? undefined,
								sort: "maturing",
							}
						: { who: p.id ?? undefined },
				)
			}
		>
			<span className="flex w-full flex-col gap-1.5">
				<Meter
					used={p.taxable}
					limit={room.limit}
					tone={room.stage === "taxed" ? "uncovered" : "covered"}
				/>
				<Ends
					from={`${fmt(p.taxable)} a year`}
					to={
						room.stage === "clear"
							? `${fmt(room.left)} left before TDS`
							: room.stage === "refund"
								? `${fmt(room.left)} left before tax`
								: "past the limit"
					}
				/>
			</span>
			{worth && last && (
				<span className="text-pretty text-sm">
					{soon.length === 1 ? soon[0]?.name : `${soon.length} holdings`}{" "}
					{soon.length === 1 ? "matures" : "mature"} by {dayOf(last)}. In{" "}
					{p.name}'s name: <b className="font-semibold">{fmt(saving)}</b> less
					tax a year.
				</span>
			)}
		</CardLink>
	);
}

function Checks({
	o,
	fy,
	people,
	onGo,
	onImport,
}: {
	o: Official;
	fy: string;
	people: ForecastPerson[];
	onGo: Go;
	onImport: () => void;
}) {
	const files = useQuery(orpc.taxFiles.list.queryOptions()).data ?? [];
	const open = openItems(o.figures);
	const theirs = people.filter((p) =>
		files.some((f) => f.fy === fy && f.kind === "ais" && f.personId === p.id),
	);
	if (!o.files.ais)
		return (
			<CardLink title="Nothing to check yet" to="Import" onClick={onImport}>
				<span className="text-muted-foreground text-sm">
					With your AIS here, the app compares it with your holdings.
				</span>
			</CardLink>
		);
	const upTo = o.files.ais.reportedTo ? dayOf(o.files.ais.reportedTo) : null;
	// An AIS made early in the year has nobody in it; that isn't agreement.
	if (open.total === 0 && o.figures?.payers.length === 0)
		return (
			<CardLink
				title="Nothing reported yet"
				to="Checks"
				onClick={() => onGo("checks")}
			>
				<span className="text-pretty text-muted-foreground text-sm">
					Your AIS has no payers for {fy} so far. Import a newer one later.
				</span>
			</CardLink>
		);
	const parts = [
		open.suggested > 0 && `${open.suggested} to confirm`,
		open.unmatched > 0 &&
			`${open.unmatched} payer${open.unmatched === 1 ? "" : "s"} not in your holdings`,
		open.missing > 0 &&
			`${open.missing} holding${open.missing === 1 ? "" : "s"} not in the AIS`,
	].filter(Boolean);
	return (
		<CardLink
			title={
				open.total === 0
					? "All settled"
					: `${open.total} thing${open.total === 1 ? "" : "s"} to check`
			}
			to="Checks"
			onClick={() => onGo("checks")}
		>
			<span className="text-pretty text-muted-foreground text-sm">
				{open.total === 0
					? `Everything lines up with the AIS${upTo ? ` up to ${upTo}` : ""}.`
					: `${parts.join(", ")}.`}
				{theirs.map((p) => (
					<TheirOpen key={p.id} fy={fy} p={p} />
				))}
			</span>
		</CardLink>
	);
}

function TheirOpen({ fy, p }: { fy: string; p: ForecastPerson }) {
	const theirs = useQuery(
		orpc.taxFiles.official.queryOptions({
			input: { fy, personId: Number(p.id) },
		}),
	);
	const n = openItems(theirs.data?.figures).total;
	return n > 0 ? ` And ${n} for ${p.name}.` : null;
}

function Regime({ fy, onGo }: { fy: string; onGo: Go }) {
	const { fmt } = useMoney();
	const profile = useQuery(orpc.tax.get.queryOptions({ input: { fy } })).data;
	const hasRules = fy in TAX_YEARS;
	const compute = useQuery({
		...orpc.tax.compute.queryOptions({ input: { fy } }),
		enabled: hasRules,
	});
	const c = compute.data;
	if (hasRules && !c)
		return <Missing what="Old vs new" error={compute.error} />;
	// Without this year's salary, or its rules, there is nothing to compare.
	if (!c?.salarySaved) return null;
	const pinned = profile?.regimeChoice;
	const name = (r: string) => (r === "new" ? "New regime" : "Old regime");
	return (
		<CardLink
			title={
				c.saving < 1
					? "Both regimes cost the same"
					: `${name(c.recommended)} is cheaper`
			}
			to="Compare"
			onClick={() => onGo("regime")}
		>
			<span className="text-pretty text-muted-foreground text-sm">
				{c.saving >= 1 && `It saves ${fmt(Math.round(c.saving))} this year.`}
				{c.otherIncome.from === "typed" &&
					" That's with the other income you typed there."}
				{pinned && ` You chose the ${pinned} one.`}
			</span>
		</CardLink>
	);
}

/** A year that has ended and isn't filed yet: about what filing will take, by the AIS. */
function Filing({
	fy,
	today,
	filing,
	onImport,
}: {
	fy: string;
	today: string;
	filing: NonNullable<Official["filing"]>;
	onImport: () => void;
}) {
	const { fmt } = useMoney();
	const [paying, setPaying] = useState(false);
	const left = aboutRupees(filing.left);
	return (
		<section className="flex flex-col gap-5">
			<div className="flex flex-col items-start gap-3">
				{left === 0 ? (
					<p
						className="font-display font-medium text-4xl"
						style={{ color: "var(--covered)" }}
					>
						Nothing left to pay
					</p>
				) : (
					<>
						<p className="text-muted-foreground">
							{left > 0
								? "About this much to pay when you file"
								: "About this much should come back"}
						</p>
						<p
							className={BIG}
							style={{ color: left > 0 ? OWED : "var(--covered)" }}
						>
							{fmt(Math.abs(left))}
						</p>
					</>
				)}
				{(left > 0 || filing.notes.length > 0) && !paying && (
					<Button
						type="button"
						variant="ghost"
						onClick={() => setPaying(true)}
						className="-ml-3 rounded-full max-md:min-h-11"
					>
						<Check className="size-4" /> I've paid some
					</Button>
				)}
			</div>
			{paying && (
				<PaidForm fy={fy} today={today} onDone={() => setPaying(false)} />
			)}
			<SplitBar
				parts={[
					{
						label: "Deducted",
						value: filing.taken,
						text: fmt(Math.round(filing.taken)),
						tone: "paid",
					},
					{
						label: "Paid by you",
						value: filing.paid,
						text: fmt(Math.round(filing.paid)),
						tone: "you",
					},
					{
						label: "Still to pay",
						value: Math.max(0, left),
						text: `about ${fmt(left)}`,
						tone: "left",
					},
				]}
			/>
			<PaidNotes notes={filing.notes} />
			{!filing.banksIn && (
				<div className="flex flex-wrap items-center gap-3">
					<span className="text-pretty text-sm">
						Banks may not have reported when this AIS was made. Import a newer
						one{today < `${Number(fy.slice(2, 6)) + 1}-07-01` && " in July"}.
					</span>
					<Button
						type="button"
						variant="outline"
						onClick={onImport}
						className="max-md:min-h-11"
					>
						<FileUp className="size-4" /> Import AIS
					</Button>
				</div>
			)}
			<p className="text-pretty text-muted-foreground text-xs">
				By your AIS: about {fmt(aboutRupees(filing.tax))} tax on{" "}
				{fmt(Math.round(filing.salary + filing.otherIncome))} of income,{" "}
				{filing.regime} regime. Leaves out interest for paying late, and share
				and fund gains unless you typed them in Old vs new.
				{filing.leavesOut.length > 0 &&
					` May also leave out what's in ${filing.leavesOut.join(" and ")}'s name and taxed as yours: their AIS for ${fy} has it.`}
			</p>
		</section>
	);
}

const FILING_GAP: Record<NonNullable<Official["filingGap"]>, string> = {
	no_rules:
		"The app has no tax rules for this year yet, so what's left to pay can't be worked out.",
	stops_early:
		"This AIS stops before 31 March. Import a newer one to see what's left to pay when you file.",
	salary_stops_early:
		"Your employer hadn't reported the whole year when this AIS was made. Import a newer one in July to see what's left to pay when you file.",
	no_salary:
		"This AIS has no salary in it, so what's left to pay can't be worked out.",
};

/** A year that is over: what was filed, or what the AIS has until it is. */
export function PastOverview({
	fy,
	today,
	onGo,
	onImport,
}: {
	fy: string;
	today: string;
	onGo: Go;
	onImport: () => void;
}) {
	const { fmt } = useMoney();
	const official = useQuery(
		orpc.taxFiles.official.queryOptions({ input: { fy, personId: null } }),
	);
	const o = official.data;
	if (!o)
		return (
			<p
				role={official.isError ? "alert" : undefined}
				className="text-muted-foreground text-sm"
			>
				{official.isError
					? `This couldn't be loaded: ${official.error.message}`
					: "Loading…"}
			</p>
		);
	const { returned: r, figures, differences: d, filing } = o;
	if (!r && !figures)
		return (
			<div className="flex flex-col items-start gap-4 rounded-2xl border border-border border-dashed px-5 py-6">
				<p className="text-pretty text-sm">
					Import the AIS for {fy} to see what's left to pay when you file. Once
					you have, import the return too and see whether the two agree.
				</p>
				<Button type="button" variant="outline" onClick={onImport}>
					<FileUp className="size-4" /> Import AIS or ITR
				</Button>
			</div>
		);
	const count = d ? d.tds.length + d.income.length : 0;
	return (
		<div className="flex flex-col gap-8">
			{r ? (
				<section className="flex flex-col gap-5">
					<div className="flex flex-col gap-3">
						<p className="text-muted-foreground">Tax for {fy}</p>
						<p className={BIG}>{fmt(r.tax)}</p>
						<p className="text-muted-foreground text-sm">
							On {fmt(r.totalIncome)} of income, {r.regime} regime
						</p>
					</div>
					<SplitBar
						parts={[
							{
								label: "Deducted",
								value: r.tds,
								text: fmt(r.tds),
								tone: "paid",
							},
							{
								label: "Paid before filing",
								value: r.taxPaid,
								text: fmt(r.taxPaid),
								tone: "you",
							},
							{
								label: "Paid on filing",
								value: Math.max(0, r.balance),
								text: fmt(Math.max(0, r.balance)),
								tone: "filing",
							},
						]}
					/>
					<p className="text-muted-foreground text-xs">
						{r.balance < 0 && `${fmt(-r.balance)} came back as a refund. `}
						{r.interestCharged > 0 &&
							`Includes ${fmt(r.interestCharged)} interest for paying late.`}
					</p>
				</section>
			) : filing ? (
				<Filing fy={fy} today={today} filing={filing} onImport={onImport} />
			) : (
				<section className="grid grid-cols-2 gap-4">
					<Fact label="Interest reported" value={fmt(figures?.interest ?? 0)} />
					<Fact
						label="Tax deducted, salary aside"
						value={fmt(figures?.tds ?? 0)}
					/>
					{o.filingGap && (
						<p className="col-span-2 text-pretty text-muted-foreground text-sm">
							{FILING_GAP[o.filingGap]}
						</p>
					)}
				</section>
			)}
			<div className="grid gap-3 md:grid-cols-2">
				{d ? (
					<CardLink
						title={
							count === 0
								? "Agrees with the AIS"
								: `${count} difference${count === 1 ? "" : "s"} from the AIS`
						}
						to="Checks"
						onClick={() => onGo("checks")}
					/>
				) : (
					<CardLink
						title={
							r
								? "Import its AIS to compare"
								: "Filed it? Import the return to compare"
						}
						to="Import"
						onClick={onImport}
					/>
				)}
			</div>
		</div>
	);
}

function Fact({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex flex-col gap-1">
			<span className="text-muted-foreground text-sm">{label}</span>
			<span className="tnum font-display font-medium text-3xl max-md:text-2xl">
				{value}
			</span>
		</div>
	);
}
