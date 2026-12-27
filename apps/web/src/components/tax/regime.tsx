import { allowedDeductions, fyLabelForDate, TAX_YEARS } from "@money/shared";
import { istToday } from "@money/shared/notifications";
import { Button } from "@money/ui/components/button";
import {
	useIsMutating,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { useMoney } from "@/lib/currency";
import { type client, orpc } from "@/utils/orpc";
import { AmountBar, Ends, Meter } from "./bars";
import { Fold } from "./parts";

type Compared = Awaited<ReturnType<typeof client.tax.compute>>;
type Profile = Awaited<ReturnType<typeof client.tax.get>>;

/** What the fields hold. Null = never typed, so the app's own figure is used. */
interface Draft {
	salaryIncome: number;
	otherIncome: number | null;
	basicSalary: number;
	hraReceived: number;
	rentPaid: number | null;
	metro: boolean;
	capitalGains: {
		equityStcg: number;
		equityLtcg: number;
		crypto: number;
		otherStcg: number;
		otherLtcg: number;
	};
	deductions: { s80c: number; s80d: number; s80tta: number; s80dd: number };
}

function draftOf(p: Profile): Draft {
	const cg = (p?.capitalGains ?? {}) as Partial<Draft["capitalGains"]>;
	const d = (p?.deductions ?? {}) as Partial<Draft["deductions"]>;
	return {
		salaryIncome: p?.salaryIncome ?? 0,
		otherIncome: p?.otherIncome ?? null,
		basicSalary: p?.basicSalary ?? 0,
		hraReceived: p?.hraReceived ?? 0,
		rentPaid: p?.rentPaid ?? null,
		// Most salaried cities are metros, so that is the start; one already worked out without it says so.
		metro: p?.metro ?? !(p?.basicSalary || p?.hraReceived),
		capitalGains: {
			equityStcg: cg.equityStcg ?? 0,
			equityLtcg: cg.equityLtcg ?? 0,
			crypto: cg.crypto ?? 0,
			otherStcg: cg.otherStcg ?? 0,
			otherLtcg: cg.otherLtcg ?? 0,
		},
		deductions: {
			s80c: d.s80c ?? 0,
			s80d: d.s80d ?? 0,
			s80tta: d.s80tta ?? 0,
			s80dd: d.s80dd ?? 0,
		},
	};
}

/** Every write to the profile shares this, so they run in order and a fresh form can wait for them. */
const SAVING = ["tax-profile"];
const inOrder = { mutationKey: SAVING, scope: { id: SAVING[0] } };

/**
 * One year's profile as typed. Only what was changed is saved, half a second later or on leaving, so a figure the app
 * worked out never turns into one the owner typed.
 */
function useProfileDraft(fy: string) {
	const qc = useQueryClient();
	const stored = useQuery(orpc.tax.get.queryOptions({ input: { fy } }));
	const saving = useIsMutating({ mutationKey: SAVING });
	const [draft, setDraft] = useState<Draft | null>(null);
	const pending = useRef<Partial<Draft>>({});
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const upsert = useMutation({
		...orpc.tax.upsert.mutationOptions(),
		...inOrder,
		onSuccess: () => qc.invalidateQueries(),
		onError: (e: Error, { fy: _, ...sent }) => {
			// kept for the next save, unless it has been typed over since
			pending.current = { ...(sent as Partial<Draft>), ...pending.current };
			toast.error(`Not saved: ${e.message}`);
		},
	});
	const { mutate } = upsert;

	const flush = useCallback(() => {
		clearTimeout(timer.current);
		const changed = pending.current;
		pending.current = {};
		if (Object.keys(changed).length > 0) mutate({ fy, ...changed });
	}, [fy, mutate]);
	useEffect(() => flush, [flush]);

	// Read once, and not while an earlier edit is still on its way, or the old figure would come back.
	const settled = saving === 0 && !stored.isFetching && stored.isSuccess;
	useEffect(() => {
		if (settled) setDraft((d) => d ?? draftOf(stored.data));
	}, [settled, stored.data]);

	/** `save` false: typed but not worth keeping, like the empty field on the way to another salary */
	const change = (patch: Partial<Draft>, save = true) => {
		setDraft((d) => d && { ...d, ...patch });
		if (!save) {
			for (const key of Object.keys(patch) as (keyof Draft)[])
				delete pending.current[key];
			return;
		}
		pending.current = { ...pending.current, ...patch };
		clearTimeout(timer.current);
		timer.current = setTimeout(flush, 500);
	};
	return {
		draft,
		change,
		flush,
		stored: stored.data,
		error: stored.error,
		saving: saving > 0,
	};
}

type RowKey = "salary" | "income" | "gains" | "deductions";

/** Which regime is cheaper for one year, and what that rests on. */
export function RegimeTab({ fy }: { fy: string }) {
	const { fmt } = useMoney();
	const { draft, change, flush, stored, error, saving } = useProfileDraft(fy);
	const hasRules = fy in TAX_YEARS;
	const compute = useQuery({
		...orpc.tax.compute.queryOptions({ input: { fy } }),
		enabled: hasRules,
	});
	const statements = useQuery(
		orpc.tax.suggestIncome.queryOptions({ input: { fy } }),
	).data;
	const [row, setRow] = useState<RowKey | null>(null);
	// Until this year has rules there is no comparison to say what the income is, so it is asked for as Overview does.
	const early = !hasRules && fy === fyLabelForDate(istToday());
	const cover = useQuery({
		...orpc.taxFiles.official.queryOptions({ input: { fy, personId: null } }),
		enabled: early,
	}).data?.cover;
	const held = useQuery({
		...orpc.tax.forecast.queryOptions({ input: {} }),
		enabled: early,
	}).data?.people[0]?.taxable;

	if (!draft)
		return (
			<p
				role={error ? "alert" : undefined}
				className="text-muted-foreground text-sm"
			>
				{error ? `This couldn't be loaded: ${error.message}` : "Loading…"}
			</p>
		);

	const hint = Math.round(statements?.salaryHint ?? 0);
	// A verdict on a salary of 0 would be wrong, and so would the after-tax rate the profile feeds.
	if (!stored?.salaryIncome)
		return (
			<AddSalary
				fy={fy}
				hasRules={hasRules}
				hint={hint}
				saving={saving}
				onSave={(salaryIncome) => {
					change({ salaryIncome });
					flush();
				}}
			/>
		);

	const c = hasRules ? compute.data : undefined;
	const income = c?.otherIncome;
	const workedOut = early ? (cover?.income ?? held) : income?.workedOut;
	const worked = Math.round(workedOut ?? statements?.passive ?? 0);
	const { capitalGains: cg, deductions: d } = draft;
	const setCg = (part: Partial<Draft["capitalGains"]>) =>
		change({ capitalGains: { ...cg, ...part } });
	const setDed = (part: Partial<Draft["deductions"]>) =>
		change({ deductions: { ...d, ...part } });
	const gains = Object.values(cg).reduce((n, v) => n + v, 0);
	const exempt = TAX_YEARS[fy]?.cg.equityLtcgExempt ?? 0;
	const used = c ? Math.max(0, exempt - c.ltcgHeadroom) : 0;
	const deducted = allowedDeductions({ ...d, hra: c?.hraExemption ?? 0 });
	const toggle = (key: RowKey) => setRow((r) => (r === key ? null : key));

	return (
		<div className="grid items-start gap-10 max-md:gap-8 lg:grid-cols-2">
			{!hasRules ? (
				<NoRules fy={fy} />
			) : c ? (
				<Verdict
					fy={fy}
					c={c}
					chosen={stored.regimeChoice as "old" | "new" | null}
					beforeSaving={flush}
				/>
			) : (
				<p
					role={compute.isError ? "alert" : undefined}
					className="text-muted-foreground text-sm"
				>
					{compute.isError
						? `The comparison couldn't be loaded: ${compute.error.message}`
						: "Loading…"}
				</p>
			)}

			<section className="flex flex-col gap-2">
				<h2 className="font-medium">What it's based on</h2>
				<ul className="flex flex-col rounded-2xl border border-border bg-card px-4">
					<BasisRow
						label="Salary"
						value={fmt(draft.salaryIncome || stored.salaryIncome)}
						open={row === "salary"}
						onToggle={() => toggle("salary")}
					>
						<SalaryField
							value={draft.salaryIncome}
							onChange={(salaryIncome) =>
								change({ salaryIncome }, salaryIncome > 0)
							}
							hint={hint}
						/>
					</BasisRow>
					<BasisRow
						label="Interest and other income"
						note={draft.otherIncome !== null ? "You typed this" : undefined}
						value={fmt(Math.round(draft.otherIncome ?? worked))}
						open={row === "income"}
						onToggle={() => toggle("income")}
					>
						<Field label="Interest, dividends and payouts">
							<Num
								nullable
								value={draft.otherIncome}
								placeholder={String(worked)}
								onChange={(v) => change({ otherIncome: v })}
							/>
							<Hint>
								{draft.otherIncome !== null ? (
									<>
										You typed this.{" "}
										{workedOut != null
											? `Overview uses ${fmt(worked)}.`
											: `Statements add up to ${fmt(worked)}.`}{" "}
										<button
											type="button"
											onClick={() => change({ otherIncome: null })}
											className="relative cursor-pointer underline underline-offset-4 after:absolute after:-inset-3 hover:text-foreground"
										>
											Use that here too
										</button>
									</>
								) : workedOut != null ? (
									"From your holdings and AIS. Type a figure to try another."
								) : (
									"Added up from your statements. Type a figure to use another."
								)}
							</Hint>
						</Field>
					</BasisRow>
					<BasisRow
						label="Share and fund gains"
						value={fmt(gains)}
						open={row === "gains"}
						onToggle={() => toggle("gains")}
						below={
							c &&
							exempt > 0 && (
								<span className="flex flex-col gap-1.5">
									<Meter used={used} limit={exempt} />
									<Ends
										from={`${fmt(used)} of ${fmt(exempt)} tax-free used`}
										to={`${fmt(Math.max(0, exempt - used))} left`}
									/>
								</span>
							)
						}
					>
						<Field label="Shares, held a year or more (12.5%)">
							<Num
								signed
								value={cg.equityLtcg}
								onChange={(v) => setCg({ equityLtcg: v ?? 0 })}
							/>
						</Field>
						<Field label="Shares, under a year (20%)">
							<Num
								signed
								value={cg.equityStcg}
								onChange={(v) => setCg({ equityStcg: v ?? 0 })}
							/>
						</Field>
						<Field label="Other, long term (12.5%)">
							<Num
								signed
								value={cg.otherLtcg}
								onChange={(v) => setCg({ otherLtcg: v ?? 0 })}
							/>
						</Field>
						<Field label="Other, short term (your slab)">
							<Num
								signed
								value={cg.otherStcg}
								onChange={(v) => setCg({ otherStcg: v ?? 0 })}
							/>
						</Field>
						<Field label="Crypto (30%)">
							<Num
								signed
								value={cg.crypto}
								onChange={(v) => setCg({ crypto: v ?? 0 })}
							/>
						</Field>
						<Hint>For a loss, put a minus in front, e.g. -50000.</Hint>
					</BasisRow>
					<BasisRow
						label="Deductions and HRA"
						note="Old regime only"
						value={fmt(Math.round(deducted))}
						open={row === "deductions"}
						onToggle={() => toggle("deductions")}
					>
						<Field label="80C (max ₹1.5 lakh)">
							<Num value={d.s80c} onChange={(v) => setDed({ s80c: v ?? 0 })} />
						</Field>
						<Field label="80D, health insurance">
							<Num value={d.s80d} onChange={(v) => setDed({ s80d: v ?? 0 })} />
						</Field>
						<Field label="80TTA, savings interest (max ₹10,000)">
							<Num
								value={d.s80tta}
								onChange={(v) => setDed({ s80tta: v ?? 0 })}
							/>
						</Field>
						<Check
							on={d.s80dd > 0}
							onChange={(on) => setDed({ s80dd: on ? 125_000 : 0 })}
						>
							80DD, a severely disabled dependent (₹1.25 lakh)
						</Check>
						<span className="border-border border-t pt-4 font-medium text-sm">
							HRA{" "}
							<span className="font-normal text-muted-foreground">
								{c ? `${fmt(Math.round(c.hraExemption))} exempt` : ""}
							</span>
						</span>
						<Field label="Basic salary">
							<Num
								value={draft.basicSalary}
								onChange={(v) =>
									change({ basicSalary: v ?? 0, metro: draft.metro })
								}
							/>
						</Field>
						<Field label="HRA received">
							<Num
								value={draft.hraReceived}
								onChange={(v) =>
									change({ hraReceived: v ?? 0, metro: draft.metro })
								}
							/>
						</Field>
						<Field label="Rent paid, a year">
							<Num
								nullable
								value={draft.rentPaid}
								placeholder={String(Math.round(statements?.rent ?? 0))}
								onChange={(v) => change({ rentPaid: v, metro: draft.metro })}
							/>
							{(statements?.rent ?? 0) >= 1 && (
								<Hint>
									Statements show {fmt(Math.round(statements?.rent ?? 0))}, used
									when this is empty.
								</Hint>
							)}
						</Field>
						<Check on={draft.metro} onChange={(metro) => change({ metro })}>
							Metro city (half of basic; elsewhere 40%)
						</Check>
					</BasisRow>
				</ul>
			</section>

			{c && row && <ResultBar c={c} updating={saving || compute.isFetching} />}
		</div>
	);
}

function SalaryField({
	value,
	onChange,
	hint,
}: {
	value: number;
	onChange: (salary: number) => void;
	/** what the statements show; 0 = nothing */
	hint: number;
}) {
	const { fmt } = useMoney();
	return (
		<Field label="Salary before tax, a year">
			<Num value={value} onChange={(v) => onChange(v ?? 0)} />
			{hint > 0 && (
				<Hint>
					Statements show {fmt(hint)}, which is what reached your bank.
				</Hint>
			)}
		</Field>
	);
}

/** The first thing a year needs. Saved whole, as half a salary would already move the after-tax rate. */
function AddSalary({
	fy,
	hasRules,
	hint,
	saving,
	onSave,
}: {
	fy: string;
	hasRules: boolean;
	hint: number;
	saving: boolean;
	onSave: (salary: number) => void;
}) {
	const [salary, setSalary] = useState(0);
	return (
		<form
			className="flex max-w-xl flex-col gap-4"
			onSubmit={(e) => {
				e.preventDefault();
				if (salary > 0) onSave(salary);
			}}
		>
			<div className="flex flex-col gap-1">
				<h2 className="font-display font-medium text-2xl">
					Add the salary for {fy}
				</h2>
				<p className="text-muted-foreground text-sm">
					{hasRules
						? "It decides which regime is cheaper."
						: `The app doesn't have the tax rules for ${fy} yet. The comparison appears once they are added.`}
				</p>
			</div>
			<div className="rounded-2xl border border-border bg-card p-4">
				<SalaryField value={salary} onChange={setSalary} hint={hint} />
			</div>
			<Button
				type="submit"
				disabled={salary <= 0 || saving}
				className="self-end max-md:min-h-11"
			>
				Save
			</Button>
		</form>
	);
}

const nameOf = (r: "old" | "new") =>
	r === "new" ? "New regime" : "Old regime";

function Verdict({
	fy,
	c,
	chosen,
	beforeSaving,
}: {
	fy: string;
	c: Compared;
	chosen: "old" | "new" | null;
	beforeSaving: () => void;
}) {
	const { fmt } = useMoney();
	const qc = useQueryClient();
	const max = Math.max(c.old.totalTax, c.new.totalTax);
	const tie = c.saving < 1;
	const loss = c.new.unusedLoss.shortTerm + c.new.unusedLoss.longTerm;
	const onError = (e: Error) => toast.error(`Not saved: ${e.message}`);
	const finalize = useMutation({
		...orpc.tax.finalize.mutationOptions(),
		...inOrder,
		onSuccess: () => qc.invalidateQueries(),
		onError,
	});
	const unpin = useMutation({
		...orpc.tax.upsert.mutationOptions(),
		...inOrder,
		onSuccess: () => qc.invalidateQueries(),
		onError,
	});
	const tip =
		tie || c.recommended === "old"
			? null
			: c.breakeven === null
				? "Old wouldn't win even with ₹10 lakh more in deductions."
				: c.breakeven > 0
					? `${fmt(c.breakeven)} more in deductions and old wins.`
					: null;
	return (
		<section className="flex flex-col gap-6">
			<div className="flex flex-col gap-2">
				<p className="text-muted-foreground">
					{tie
						? "Both regimes cost the same"
						: `${nameOf(c.recommended)} saves`}
				</p>
				{!tie && (
					<p
						className="tnum font-display font-medium text-5xl leading-none tracking-tight"
						style={{ color: "var(--covered)" }}
					>
						{fmt(Math.round(c.saving))}
					</p>
				)}
			</div>
			<ul className="flex flex-col gap-4">
				{(["old", "new"] as const).map((r) => (
					<li key={r} className="flex flex-col gap-1.5">
						<span className="flex items-baseline justify-between gap-3">
							<span className="text-sm">{nameOf(r)}</span>
							<span className="tnum font-medium">{fmt(c[r].totalTax)}</span>
						</span>
						<AmountBar
							thick
							value={c[r].totalTax}
							max={max}
							tone={tie || r === c.recommended ? "covered" : "quiet"}
						/>
					</li>
				))}
			</ul>
			{(tip || loss > 0) && (
				<p className="text-pretty text-sm">
					{tip} {loss > 0 && `${fmt(loss)} of losses found no gain to offset.`}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-3 text-sm">
				{chosen ? (
					<>
						<span>{nameOf(chosen)} chosen for this year.</span>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="max-md:min-h-11"
							disabled={unpin.isPending}
							onClick={() => unpin.mutate({ fy, regimeChoice: null })}
						>
							Undo
						</Button>
					</>
				) : (
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="max-md:min-h-11"
						disabled={finalize.isPending}
						onClick={() => {
							beforeSaving();
							finalize.mutate({ fy, regimeChoice: c.recommended });
						}}
					>
						Finalise {fy} ({c.recommended})
					</Button>
				)}
			</div>
			<Fold title="How it's worked out">
				<li>
					<Workings c={c} />
				</li>
			</Fold>
		</section>
	);
}

function Workings({ c }: { c: Compared }) {
	const { fmt } = useMoney();
	const lines: [string, (r: Compared["old"]) => number][] = [
		["Income", (r) => r.grossIncome],
		["Taxed at slab rates", (r) => r.ordinaryTaxable],
		["Tax on that", (r) => r.slabTax],
		["Rebate (87A)", (r) => -r.rebate],
		["Tax on gains", (r) => r.cgTax],
		["Surcharge", (r) => r.surcharge],
		["Cess (4%)", (r) => r.cess],
		["Total tax", (r) => r.totalTax],
	];
	return (
		<table className="tnum w-full text-sm">
			<thead>
				<tr className="text-muted-foreground text-xs">
					<th scope="col" className="py-1.5 text-left font-normal">
						<span className="sr-only">Step</span>
					</th>
					<th scope="col" className="py-1.5 pl-3 text-right font-normal">
						Old
					</th>
					<th scope="col" className="py-1.5 pl-3 text-right font-normal">
						New
					</th>
				</tr>
			</thead>
			<tbody>
				{lines
					.filter(([, of]) => of(c.old) !== 0 || of(c.new) !== 0)
					.map(([label, of]) => (
						<tr key={label} className="border-border border-t last:font-medium">
							<th scope="row" className="py-1.5 text-left font-[inherit]">
								{label}
							</th>
							<td className="py-1.5 pl-3 text-right">{fmt(of(c.old))}</td>
							<td className="py-1.5 pl-3 text-right">{fmt(of(c.new))}</td>
						</tr>
					))}
			</tbody>
		</table>
	);
}

function NoRules({ fy }: { fy: string }) {
	// Which year's rules the after-tax KPI falls back to meanwhile.
	const kpi = useQuery(orpc.tax.getKpiConfig.queryOptions()).data;
	const meanwhile =
		kpi?.source === "profile" && kpi.currentFy === fy && kpi.rulesFy !== fy
			? kpi.rulesFy
			: null;
	return (
		<p className="rounded-2xl border border-border border-dashed p-5 text-muted-foreground text-sm">
			The app doesn't have the tax rules for {fy} yet, so it can't compare the
			regimes. What you enter is saved, and the comparison appears once they are
			added.
			{meanwhile && ` Until then the after-tax KPI uses ${meanwhile} rules.`}
		</p>
	);
}

/** The answer, pinned to the foot of the page on a phone while a row's fields are open above it. */
function ResultBar({ c, updating }: { c: Compared; updating: boolean }) {
	const { fmt } = useMoney();
	return (
		<div className="sticky bottom-0 z-10 -mx-4 px-4 pt-2 pb-3 md:hidden">
			<output
				aria-live="polite"
				className="flex items-center gap-3 rounded-2xl border border-[var(--covered)]/40 bg-card/95 px-4 py-3 shadow-[0_10px_30px_rgb(0_0_0/0.18)] backdrop-blur-xl"
			>
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="font-medium text-base">
						{c.saving < 1
							? "Both regimes cost the same"
							: `${nameOf(c.recommended)} saves ${fmt(c.saving)}`}
					</span>
					<span className="tnum truncate text-muted-foreground text-sm">
						Old {fmt(c.old.totalTax)} · New {fmt(c.new.totalTax)}
					</span>
				</span>
				<span
					className={`text-muted-foreground text-xs transition-opacity ${updating ? "opacity-100" : "opacity-0"}`}
				>
					Updating…
				</span>
			</output>
		</div>
	);
}

/** One thing the comparison rests on: its figure, and its fields when opened. */
function BasisRow({
	label,
	note,
	value,
	below,
	open,
	onToggle,
	children,
}: {
	label: string;
	note?: string;
	value: string;
	below?: ReactNode;
	open: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	return (
		<li className="border-border border-b last:border-b-0">
			<button
				type="button"
				onClick={onToggle}
				aria-expanded={open}
				className="flex w-full cursor-pointer flex-col justify-center gap-2.5 py-3 text-left max-md:min-h-14"
			>
				<span className="flex w-full items-center gap-3">
					<span className="min-w-0 flex-1 text-sm">
						{label}
						{note && (
							<span className="block text-muted-foreground text-xs">
								{note}
							</span>
						)}
					</span>
					<span className="tnum font-medium text-sm">{value}</span>
					<ChevronRight
						className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
					/>
				</span>
				{below}
			</button>
			{open && <div className="flex flex-col gap-4 pt-1 pb-5">{children}</div>}
		</li>
	);
}

/** Label left and field right, like a phone's own forms, so a row's fields read as a list of amounts. */
function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: the control is always the first child
		<label className="grid grid-cols-[minmax(0,1fr)_9.5rem] items-center gap-x-3 gap-y-1">
			<span className="text-sm leading-snug">{label}</span>
			{children}
		</label>
	);
}

function Hint({ children }: { children: ReactNode }) {
	return (
		<span className="col-span-2 text-muted-foreground text-xs">{children}</span>
	);
}

function Check({
	on,
	onChange,
	children,
}: {
	on: boolean;
	onChange: (on: boolean) => void;
	children: ReactNode;
}) {
	return (
		<label className="flex min-h-9 cursor-pointer items-center gap-3 text-sm max-md:min-h-11">
			<input
				type="checkbox"
				checked={on}
				onChange={(e) => onChange(e.target.checked)}
				className="size-4 shrink-0 accent-foreground max-md:size-5"
			/>
			{children}
		</label>
	);
}

/** "Next" on a phone keyboard walks to the following amount; on the last one it closes the keyboard. */
function focusNextAmount(from: HTMLInputElement) {
	const all = [
		...document.querySelectorAll<HTMLInputElement>("input[data-tax-amount]"),
	];
	const next = all[all.indexOf(from) + 1];
	if (next) next.focus();
	else from.blur();
}

function Num({
	value,
	onChange,
	signed,
	nullable,
	placeholder = "0",
}: {
	value: number | null;
	/** null only from a `nullable` field, when it is emptied */
	onChange: (v: number | null) => void;
	/** a gain, where a minus is a loss */
	signed?: boolean;
	/** empty means "use the app's own figure", so 0 has to show as 0 */
	nullable?: boolean;
	placeholder?: string;
}) {
	// A signed field keeps what is typed, as a lone "-" isn't a number yet but mustn't vanish.
	const [text, setText] = useState<string | null>(null);
	const shown = value === null || (value === 0 && !nullable) ? "" : value;
	return (
		<span className="relative flex flex-col">
			<span
				aria-hidden="true"
				className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-base text-muted-foreground md:text-sm"
			>
				₹
			</span>
			<input
				type={signed ? "text" : "number"}
				// a phone's number pad has no minus key
				inputMode={signed ? "text" : "decimal"}
				enterKeyHint="next"
				data-tax-amount=""
				value={signed ? (text ?? shown) : shown}
				placeholder={placeholder}
				onChange={(e) => {
					if (!signed) {
						const raw = e.target.value;
						return onChange(raw === "" && nullable ? null : Number(raw) || 0);
					}
					const next = e.target.value.replace(/[^\d.-]/g, "");
					setText(next);
					onChange(Number(next) || 0);
				}}
				onBlur={() => setText(null)}
				onKeyDown={(e) => {
					if (
						e.key !== "Enter" ||
						!window.matchMedia("(max-width: 767px)").matches
					)
						return;
					e.preventDefault();
					focusNextAmount(e.currentTarget);
				}}
				className="h-9 w-full rounded-md border border-input bg-background pr-3 pl-7 text-right text-foreground text-sm tabular-nums shadow-xs outline-none focus-visible:border-ring max-md:h-11 max-md:rounded-lg max-md:text-base"
			/>
		</span>
	);
}
