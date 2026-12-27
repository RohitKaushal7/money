import {
	type ForecastHolding,
	type ForecastPerson,
	formatDate,
} from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Select } from "@money/ui/components/select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { HoldingSheet } from "@/components/plan/holding-sheet";
import { PersonForm } from "@/components/plan/person-form";
import { useItemSheet } from "@/components/plan/use-item-sheet";
import { useMoney } from "@/lib/currency";
import { haptics } from "@/lib/haptics";
import { clubbingNote, usePeople } from "@/lib/people";
import { byMaturity, EVERYONE, ME } from "@/lib/tax-page";
import { roomState, taxedAsOwner, taxGroups } from "@/lib/tax-view";
import { orpc } from "@/utils/orpc";
import { AmountBar, Ends, Meter } from "./bars";
import { AddSalaryLink, BasisNote, Fold, HoldingRow, WhoPicker } from "./parts";
import { PersonSection } from "./person-section";

export type HoldingSort = "tax" | "maturing";
/** What the owner is trying out. It lives above the tabs, so a look at another one doesn't lose it. */
export interface Trying {
	ticked: string[];
	/** a person's id; null = the first there is */
	toWhom: string | null;
	sort: HoldingSort;
}

/**
 * What each holding costs in tax over a full year, and, by ticking some, what someone else holding them would save.
 * Trying it changes nothing.
 */
export function Holdings({
	who,
	onWho,
	trying,
	onTry,
	adding,
	onAdding,
	onAddSalary,
	openId,
	onClosed,
}: {
	who: string;
	onWho: (who: string) => void;
	trying: Trying;
	onTry: (change: Partial<Trying>) => void;
	/** whether a new person is being added */
	adding: boolean;
	onAdding: (adding: boolean) => void;
	onAddSalary: () => void;
	/** a link asking for this holding's editor */
	openId?: string;
	onClosed: () => void;
}) {
	const qc = useQueryClient();
	const forecast = useQuery(orpc.tax.forecast.queryOptions({ input: {} }));
	const stored = useQuery(orpc.plan.investments.queryOptions());
	const { people } = usePeople();

	const linked = openId
		? (stored.data ?? []).find((i) => i.id === openId)
		: undefined;
	const sheet = useItemSheet(linked?.id, onClosed);
	const linkedOwner = linked?.ownerId;
	useEffect(() => {
		if (linkedOwner) onWho(linkedOwner);
	}, [linkedOwner, onWho]);
	// a link to something deleted has nothing to open
	const linkGone = openId != null && stored.data != null && !linked;
	useEffect(() => {
		if (linkGone) onClosed();
	}, [linkGone, onClosed]);

	const done = () => qc.invalidateQueries();
	const saved = () => {
		haptics.saved();
		done();
	};
	// The sheet has closed by the time a save fails, so a failure has to say so itself.
	const onError = (e: Error) => toast.error(`Not saved: ${e.message}`);
	const add = useMutation({
		...orpc.plan.addInvestment.mutationOptions(),
		onSuccess: saved,
		onError,
	});
	const update = useMutation({
		...orpc.plan.updateInvestment.mutationOptions(),
		onSuccess: saved,
		onError,
	});
	const del = useMutation({
		...orpc.plan.deleteInvestment.mutationOptions(),
		onSuccess: done,
		onError,
	});

	const f = forecast.data;
	if (!f)
		return (
			<p
				role={forecast.isError ? "alert" : undefined}
				className="text-muted-foreground text-sm"
			>
				{forecast.isError
					? `Your holdings couldn't be loaded: ${forecast.error.message}`
					: "Loading…"}
			</p>
		);
	const others = f.people.filter((p) => p.id !== null);
	const me = f.people.find((p) => p.id === null);
	const shown = others.find((p) => p.id === who);
	const editing = sheet.id
		? (stored.data ?? []).find((i) => i.id === sheet.id)
		: undefined;

	return (
		<section className="flex flex-col gap-6">
			<BasisNote f={f} />
			<div className="flex flex-wrap items-center justify-between gap-3">
				<WhoPicker
					options={[
						{ key: ME, label: "Me" },
						...others.map((p) => ({ key: p.id ?? "", label: p.name ?? "" })),
						...(others.length > 0
							? [{ key: EVERYONE, label: "Everyone" }]
							: []),
					]}
					value={who === EVERYONE || shown ? who : ME}
					onChange={onWho}
				/>
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="max-md:min-h-11"
					onClick={() => onAdding(true)}
				>
					<Plus className="size-3.5" /> Add a person
				</Button>
			</div>
			{adding && (
				<div className="max-w-md">
					<PersonForm
						onSaved={(p) => {
							onAdding(false);
							onWho(p.id);
						}}
						onCancel={() => onAdding(false)}
					/>
				</div>
			)}

			{shown ? (
				<PersonSection
					key={shown.id}
					p={shown}
					person={people.find((x) => x.id === shown.id)}
					onOpen={sheet.show}
					onAdd={() => sheet.show(null)}
					onRemoved={() => onWho(ME)}
				/>
			) : who === EVERYONE ? (
				<Everyone people={f.people} total={f.totalTax} onPick={onWho} />
			) : (
				me && (
					<Mine
						me={me}
						all={f.people}
						salaried={f.salary !== null}
						onAddSalary={onAddSalary}
						others={others.filter((p) => people.some((x) => x.id === p.id))}
						trying={trying}
						onTry={onTry}
						onOpen={sheet.show}
					/>
				)
			)}

			{(sheet.id == null || editing) && (
				<HoldingSheet
					key={sheet.key}
					open={sheet.open}
					initial={editing}
					defaults={{ ownerId: shown?.id ?? undefined, countsInPlan: false }}
					pending={editing ? update.isPending : add.isPending}
					onClose={sheet.close}
					onDelete={
						editing
							? () => {
									del.mutate({ id: Number(editing.id) });
									sheet.close();
								}
							: undefined
					}
					onSave={(d) => {
						if (editing) update.mutate({ id: Number(editing.id), ...d });
						else add.mutate(d);
						sheet.close();
					}}
				/>
			)}
		</section>
	);
}

function Mine({
	me,
	all,
	salaried,
	onAddSalary,
	others,
	trying,
	onTry,
	onOpen,
}: {
	me: ForecastPerson;
	all: ForecastPerson[];
	/** without a salary the tax can't be known, so the list is of income */
	salaried: boolean;
	onAddSalary: () => void;
	others: ForecastPerson[];
	trying: Trying;
	onTry: (change: Partial<Trying>) => void;
	onOpen: (id: string) => void;
}) {
	const { fmt } = useMoney();
	const { nameOf } = usePeople();
	const mine = taxedAsOwner(all);
	const inPlan = mine.filter((h) => h.countsInPlan || h.clubbed);
	const groups = taxGroups(inPlan);
	const taxable = inPlan.filter((h) => !h.taxFree && h.yearlyIncome !== null);
	const free = mine.filter((h) => h.taxFree && h.yearlyIncome !== null);
	const uncounted = me.holdings.filter((h) => !h.countsInPlan);
	const outside = uncounted.filter((h) => !h.taxFree && h.yearlyIncome);
	const amountOf = (h: ForecastHolding) =>
		(salaried ? h.tax : h.yearlyIncome) ?? 0;
	const max = Math.max(0, ...[...taxable, ...outside].map(amountOf));
	const canTry = salaried && others.length > 0;
	// Only the owner's own can go to someone else; one edited or sold meanwhile drops out of the sum.
	const movable = new Set(
		me.holdings.filter((h) => !h.taxFree && h.yearlyIncome).map((h) => h.id),
	);
	const ticked = trying.ticked.filter((id) => movable.has(id));
	const tick = (id: string) =>
		onTry({
			ticked: ticked.includes(id)
				? ticked.filter((t) => t !== id)
				: [...ticked, id],
		});
	const rows = (list: ForecastHolding[]) => (
		<ul className="flex flex-col">
			{list.map((h) => (
				<TaxRow
					key={h.id}
					h={h}
					amount={amountOf(h)}
					max={max}
					owner={
						h.clubbed
							? nameOf(
									all.find((p) => p.holdings.some((x) => x.id === h.id))?.id,
								)
							: null
					}
					ticked={ticked.includes(h.id)}
					tickable={canTry}
					onTick={movable.has(h.id) ? () => tick(h.id) : undefined}
					onOpen={() => onOpen(h.id)}
				/>
			))}
		</ul>
	);

	return (
		<div className="flex flex-col gap-5">
			<div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
				<div className="flex flex-col gap-1">
					<span className="tnum font-display font-medium text-4xl">
						{fmt(Math.round(salaried ? me.tax : me.taxable))}
					</span>
					<span className="text-muted-foreground text-sm">
						{salaried
							? `tax a year on ${fmt(Math.round(me.taxable))} of income`
							: "taxable income a year"}
					</span>
					{!salaried && (
						<span className="pt-1 text-sm">
							<AddSalaryLink onClick={onAddSalary} /> to see what it costs in
							tax.
						</span>
					)}
				</div>
				{salaried && taxable.length > 1 && (
					<Select
						value={trying.sort}
						onValueChange={(sort) => onTry({ sort: sort as HoldingSort })}
						options={[
							{ value: "tax", label: "Most tax first" },
							{ value: "maturing", label: "Maturing soonest" },
						]}
						aria-label="Order"
						className="h-9 w-auto min-w-44 max-md:h-11"
					/>
				)}
			</div>

			{taxable.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					Nothing you hold pays taxable income yet. Add holdings on the Plan
					page.
				</p>
			) : trying.sort === "maturing" || !salaried ? (
				rows(byMaturity(taxable))
			) : (
				<div className="flex flex-col">
					{groups.map((g, i) =>
						g.grouped ? (
							<Group
								key={g.key}
								name={g.name}
								count={g.holdings.length}
								tax={fmt(Math.round(g.tax))}
								open={i === 0}
							>
								{rows(g.holdings)}
							</Group>
						) : (
							<div key={g.key}>{rows(g.holdings)}</div>
						),
					)}
				</div>
			)}

			{canTry && (
				<TryPanel
					ticked={ticked}
					people={others}
					toWhom={trying.toWhom}
					onTry={onTry}
				/>
			)}

			{uncounted.length > 0 && (
				<Fold
					title={`${uncounted.length} not in your plan, still taxed as yours`}
					open={outside.some((h) => ticked.includes(h.id))}
				>
					<li>
						{rows(outside)}
						<ul>
							{uncounted
								.filter((h) => !outside.includes(h))
								.map((h) => (
									<HoldingRow key={h.id} h={h} onOpen={() => onOpen(h.id)} />
								))}
						</ul>
					</li>
				</Fold>
			)}
			{free.length > 0 && (
				<Fold
					title={`${free.length} tax-free, ${fmt(Math.round(me.taxFree))} a year`}
				>
					{free.map((h) => (
						<HoldingRow key={h.id} h={h} onOpen={() => onOpen(h.id)} />
					))}
				</Fold>
			)}
		</div>
	);
}

function Group({
	name,
	count,
	tax,
	open: initial,
	children,
}: {
	name: string;
	count: number;
	tax: string;
	open: boolean;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(initial);
	return (
		<div className="border-border border-b last:border-b-0">
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				className="flex min-h-14 w-full cursor-pointer items-center gap-2 text-left hover:bg-secondary/20"
			>
				<ChevronRight
					className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
				/>
				<span className="min-w-0 flex-1 truncate font-medium">
					{name}{" "}
					<span className="font-normal text-muted-foreground text-sm">
						{count}
					</span>
				</span>
				<span className="tnum font-medium">{tax}</span>
			</button>
			{open && (
				<div className="mb-3 ml-[7px] border-border border-l-2">{children}</div>
			)}
		</div>
	);
}

function TaxRow({
	h,
	amount,
	max,
	owner,
	ticked,
	tickable,
	onTick,
	onOpen,
}: {
	h: ForecastHolding;
	/** what the bar and the figure say */
	amount: number;
	max: number;
	/** whose name it is in, when that isn't the owner's */
	owner: string | null;
	ticked: boolean;
	/** whether the list has tick boxes; a row that can't move leaves its space empty */
	tickable: boolean;
	onTick?: () => void;
	onOpen: () => void;
}) {
	const { fmt } = useMoney();
	return (
		<li
			className={`flex items-stretch border-border border-b last:border-b-0 ${ticked ? "bg-[var(--covered)]/8" : ""}`}
		>
			{tickable && onTick ? (
				<label className="grid w-11 shrink-0 cursor-pointer place-items-center md:w-9">
					<input
						type="checkbox"
						checked={ticked}
						onChange={onTick}
						aria-label={`Try ${h.name} in another name`}
						className="size-5 accent-[var(--covered)] md:size-4"
					/>
				</label>
			) : (
				<span className={`shrink-0 ${tickable ? "w-11 md:w-9" : "w-2"}`} />
			)}
			<button
				type="button"
				onClick={onOpen}
				className="grid min-h-14 min-w-0 flex-1 cursor-pointer grid-cols-[minmax(0,1.2fr)_minmax(3rem,1fr)_4.25rem] items-center gap-3 py-2 text-left hover:bg-secondary/20"
			>
				<span className="min-w-0">
					<span className="block truncate text-sm">{h.name}</span>
					<span className="block truncate text-muted-foreground text-xs">
						{[
							h.maturityDate ? formatDate(h.maturityDate) : null,
							owner && `in ${owner}'s name`,
						]
							.filter(Boolean)
							.join(" · ") || "no maturity date"}
					</span>
				</span>
				<AmountBar value={amount} max={max} />
				<span className="tnum text-right text-sm">
					{fmt(Math.round(amount))}
				</span>
			</button>
		</li>
	);
}

/** The answer to "what if they held it?", pinned to the foot of the view while boxes are ticked. */
function TryPanel({
	ticked,
	people,
	toWhom,
	onTry,
}: {
	ticked: string[];
	people: ForecastPerson[];
	toWhom: string | null;
	onTry: (change: Partial<Trying>) => void;
}) {
	const { fmt } = useMoney();
	const person = people.find((p) => p.id === toWhom) ?? people[0];
	const result = useQuery({
		...orpc.tax.forecast.queryOptions({
			input: {
				moves: ticked.map((id) => ({
					holdingId: Number(id),
					ownerId: Number(person?.id),
				})),
			},
		}),
		enabled: ticked.length > 0 && person?.id != null,
	});
	if (!person) return null;
	const picker = people.length > 1 && (
		<Select
			value={person.id ?? ""}
			onValueChange={(id) => onTry({ toWhom: id })}
			options={people.map((p) => ({ value: p.id ?? "", label: p.name ?? "" }))}
			aria-label="Who would hold it"
			className="h-9 w-auto max-w-40 max-md:h-11"
		/>
	);
	if (ticked.length === 0)
		return (
			<p className="text-muted-foreground text-sm">
				Tick a holding to see what it would save in {person.name}'s name.
				Nothing is changed.
			</p>
		);
	const clubbed =
		person.relation === "spouse" ||
		person.relation === "sons_wife" ||
		person.relation === "minor_child";
	const after = result.data?.people.find((p) => p.id === person.id);
	const before = roomState(person);
	const room = after ? roomState(after) : null;
	const saving = Math.round(result.data?.saving ?? 0);
	return (
		<output
			aria-live="polite"
			className="sticky bottom-2 z-10 flex flex-col gap-3 rounded-2xl border border-border bg-card/95 px-4 py-3.5 shadow-[0_10px_30px_rgb(0_0_0/0.18)] backdrop-blur-xl"
		>
			<span className="flex flex-col">
				<span className="flex items-center justify-between gap-2">
					<span className="min-w-0 truncate text-sm">
						{ticked.length} in {person.name}'s name
					</span>
					<span className="-my-1 -mr-2 flex shrink-0 items-center gap-1">
						{picker}
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="max-md:min-h-11"
							onClick={() => onTry({ ticked: [] })}
						>
							Clear
						</Button>
					</span>
				</span>
				<span
					className="tnum font-display font-medium text-2xl"
					style={saving > 0 ? { color: "var(--covered)" } : undefined}
				>
					{clubbed || (result.data && saving === 0)
						? "Saves nothing"
						: !result.data
							? "…"
							: saving > 0
								? `Saves ${fmt(saving)} a year`
								: `Costs ${fmt(-saving)} more a year`}
				</span>
			</span>
			{!clubbed && !after && (
				// the last answer was about someone or something else, so it isn't shown meanwhile
				<span
					role={result.isError ? "alert" : undefined}
					className="min-h-7 text-muted-foreground text-xs"
				>
					{result.isError
						? `This couldn't be worked out: ${result.error.message}`
						: "Working it out"}
				</span>
			)}
			{clubbed ? (
				<span className="text-muted-foreground text-xs">
					{clubbingNote(person.relation)}
				</span>
			) : (
				after &&
				room &&
				before && (
					<span className="flex flex-col gap-1.5">
						<Meter
							used={person.taxable}
							added={after.taxable - person.taxable}
							limit={room.limit}
							tone={room.stage === "taxed" ? "uncovered" : "covered"}
						/>
						<Ends
							from={`${person.name} would earn ${fmt(Math.round(after.taxable))}`}
							to={
								room.stage === "clear"
									? `${fmt(Math.round(room.left))} left before TDS`
									: room.stage === "refund"
										? "no tax, but TDS is cut first"
										: `${fmt(Math.round(after.tax))} tax to pay`
							}
						/>
					</span>
				)
			)}
		</output>
	);
}

function Everyone({
	people,
	total,
	onPick,
}: {
	people: ForecastPerson[];
	total: number;
	onPick: (who: string) => void;
}) {
	const { fmt } = useMoney();
	const max = Math.max(0, ...people.map((p) => p.taxable));
	return (
		<div className="flex flex-col gap-5">
			<div className="flex flex-col gap-1">
				<span className="tnum font-display font-medium text-4xl">
					{fmt(Math.round(total))}
				</span>
				<span className="text-muted-foreground text-sm">
					tax a year on everyone's holdings
				</span>
			</div>
			<ul className="flex flex-col">
				{people.map((p) => (
					<li
						key={p.id ?? ME}
						className="border-border border-b last:border-b-0"
					>
						<button
							type="button"
							onClick={() => onPick(p.id ?? ME)}
							className="flex w-full cursor-pointer flex-col gap-2 py-3 text-left hover:bg-secondary/20"
						>
							<span className="flex w-full items-baseline justify-between gap-3">
								<span className="truncate font-medium">{p.name ?? "Me"}</span>
								<span className="tnum shrink-0 text-sm">
									{fmt(Math.round(p.tax))}{" "}
									<span className="text-muted-foreground text-xs">tax</span>
								</span>
							</span>
							<AmountBar value={p.taxable} max={max} />
							<span className="tnum text-muted-foreground text-xs">
								{fmt(Math.round(p.taxable))} a year taxable
							</span>
						</button>
					</li>
				))}
			</ul>
		</div>
	);
}
