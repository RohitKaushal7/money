import type { ForecastPerson, TaxForecast } from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Select } from "@money/ui/components/select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { HoldingSheet } from "@/components/plan/holding-sheet";
import { PersonForm } from "@/components/plan/person-form";
import { useItemSheet } from "@/components/plan/use-item-sheet";
import { TabBar } from "@/components/tab-bar";
import { useMoney } from "@/lib/currency";
import { haptics } from "@/lib/haptics";
import { usePeople } from "@/lib/people";
import {
	roomState,
	type TaxGroup,
	taxedAsOwner,
	taxGroups,
} from "@/lib/tax-view";
import { orpc } from "@/utils/orpc";
import { Block, Figure, HoldingRow } from "./parts";
import { PersonSection } from "./person-section";
import { WhatIf } from "./what-if";

/** Who the page is about, besides a person's id. */
export const ME = "me";
export const EVERYONE = "all";

/**
 * Where the tax comes from: every holding's cost in tax over a full year, for the owner and anyone whose name
 * holdings are in. Planning figures, separate from the calculator below it.
 */
export function TaxForecastSection({
	openId,
	onClosed,
	who,
	onWho: setWho,
}: {
	/** a link asking for this holding's editor */
	openId?: string;
	onClosed: () => void;
	/** a person's id, {@link ME} or {@link EVERYONE} */
	who: string;
	onWho: (who: string) => void;
}) {
	const qc = useQueryClient();
	const forecast = useQuery(orpc.tax.forecast.queryOptions({ input: {} }));
	const stored = useQuery(orpc.plan.investments.queryOptions());
	const { people } = usePeople();
	const [addingPerson, setAddingPerson] = useState(false);

	const linked = openId
		? (stored.data ?? []).find((i) => i.id === openId)
		: undefined;
	const sheet = useItemSheet(linked?.id, onClosed);
	const linkedOwner = linked?.ownerId;
	useEffect(() => {
		if (linkedOwner) setWho(linkedOwner);
	}, [linkedOwner, setWho]);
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
	if (!f) return null;
	const others = f.people.filter((p) => p.id !== null);
	const me = f.people.find((p) => p.id === null);
	const shown = others.find((p) => p.id === who);
	// someone removed while their tab was open
	const at = who === EVERYONE || shown ? who : ME;
	const tabs = [
		{ key: ME, label: "Me" },
		...others.map((p) => ({ key: p.id ?? "", label: p.name ?? "" })),
		{ key: EVERYONE, label: "Everyone" },
	];
	const editing = sheet.id
		? (stored.data ?? []).find((i) => i.id === sheet.id)
		: undefined;
	const years = [
		f.profileFy && f.profileFy !== f.fy ? `${f.profileFy} salary` : null,
		f.rulesFy !== f.fy ? `${f.rulesFy} tax rules` : null,
	].filter(Boolean);

	return (
		<section className="flex flex-col gap-5 max-md:gap-4">
			<div className="flex flex-wrap items-end justify-between gap-3">
				<div className="flex flex-col gap-0.5">
					<h2 className="font-display font-medium text-xl">
						Where your tax comes from
					</h2>
					<p className="text-muted-foreground text-sm">
						A full year at today's holdings
						{years.length > 0 && `, using your ${years.join(" and ")}`}
					</p>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="max-md:min-h-11"
					onClick={() => setAddingPerson(true)}
				>
					<Plus className="size-3.5" /> Add a person
				</Button>
			</div>

			{addingPerson && (
				<div className="max-w-md">
					<PersonForm
						onSaved={(p) => {
							setAddingPerson(false);
							setWho(p.id);
						}}
						onCancel={() => setAddingPerson(false)}
					/>
				</div>
			)}

			{others.length > 0 &&
				(tabs.length <= 4 ? (
					<TabBar tabs={tabs} active={at} onSelect={setWho} />
				) : (
					<Select
						value={at}
						onValueChange={setWho}
						options={tabs.map((t) => ({ value: t.key, label: t.label }))}
						aria-label="Whose tax"
						className="h-9 w-auto min-w-40 self-start max-md:h-11 max-md:w-full"
					/>
				))}

			{at === ME && me && (
				<Mine
					me={me}
					forecast={f}
					salary={f.salary}
					others={others.filter((p) => people.some((x) => x.id === p.id))}
					onOpen={sheet.show}
				/>
			)}
			{shown && (
				<PersonSection
					key={shown.id}
					p={shown}
					person={people.find((x) => x.id === shown.id)}
					onOpen={sheet.show}
					onAdd={() => sheet.show(null)}
					onRemoved={() => setWho(ME)}
				/>
			)}
			{at === EVERYONE && <Everyone forecast={f} onPick={setWho} />}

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
	forecast,
	salary,
	others,
	onOpen,
}: {
	me: ForecastPerson;
	forecast: TaxForecast & { fy: string };
	salary: number | null;
	others: ForecastPerson[];
	onOpen: (id: string) => void;
}) {
	const { fmt } = useMoney();
	const { nameOf } = usePeople();
	const mine = taxedAsOwner(forecast.people);
	const groups = taxGroups(mine.filter((h) => h.countsInPlan || h.clubbed));
	const free = mine.filter((h) => h.taxFree && h.yearlyIncome !== null);
	const uncounted = me.holdings.filter((h) => !h.countsInPlan);
	const taken = useQuery(
		orpc.taxFiles.official.queryOptions({
			input: { fy: forecast.fy, personId: null },
		}),
	).data?.figures?.tds;
	const ownerOf = (id: string) =>
		nameOf(
			forecast.people.find((p) => p.holdings.some((h) => h.id === id))?.id,
		);

	return (
		<div className="flex flex-col gap-6">
			<div className="grid grid-cols-3 gap-4 max-md:grid-cols-2">
				<div className="max-md:col-span-2">
					<Figure label="Tax your holdings add" value={fmt(me.tax)} strong />
				</div>
				<Figure label="Taxable income" value={fmt(me.taxable)} />
				<Figure label="Tax-free income" value={fmt(me.taxFree)} />
			</div>
			{taken ? (
				<p className="-mt-3 text-muted-foreground text-sm">
					{fmt(taken)} already deducted, going by the AIS below.
				</p>
			) : null}
			{salary === null && (
				<p className="rounded-xl border border-border border-dashed px-4 py-3 text-muted-foreground text-sm">
					Add your salary below to see what your holdings really cost in tax.
				</p>
			)}
			{groups.length === 0 && free.length === 0 && uncounted.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					Nothing you hold pays taxable income yet. Add holdings on the Plan
					page.
				</p>
			) : (
				<div className="flex flex-col">
					<ul className="flex flex-col">
						{groups.map((g) =>
							g.grouped ? (
								<GroupRow key={g.key} g={g} ownerOf={ownerOf} onOpen={onOpen} />
							) : (
								g.holdings.map((h) => (
									<HoldingRow
										key={h.id}
										h={h}
										note={ownerOf(h.id)}
										onOpen={() => onOpen(h.id)}
									/>
								))
							),
						)}
					</ul>
					{free.length > 0 && (
						<p className="pt-3 text-muted-foreground text-xs">
							Tax-free:{" "}
							{[...new Set(free.map((h) => h.group ?? h.name))].join(", ")}
						</p>
					)}
				</div>
			)}
			{uncounted.length > 0 && (
				<Block title="Not in your plan" hint="Yours, and still taxed">
					<ul className="flex flex-col">
						{uncounted.map((h) => (
							<HoldingRow key={h.id} h={h} onOpen={() => onOpen(h.id)} />
						))}
					</ul>
				</Block>
			)}
			{others.length > 0 && (
				<WhatIf
					mine={me.holdings.filter((h) => !h.taxFree && h.yearlyIncome)}
					people={others}
				/>
			)}
		</div>
	);
}

function GroupRow({
	g,
	ownerOf,
	onOpen,
}: {
	g: TaxGroup;
	ownerOf: (id: string) => string | null;
	onOpen: (id: string) => void;
}) {
	const { fmt } = useMoney();
	const [open, setOpen] = useState(false);
	return (
		<li className="border-border border-b last:border-b-0">
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				className="flex min-h-14 w-full cursor-pointer items-center gap-3 py-2 text-left transition-colors hover:bg-secondary/20 active:bg-secondary/40"
			>
				<ChevronRight
					className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
				/>
				<span className="min-w-0 flex-1">
					<span className="block truncate font-medium text-sm">{g.name}</span>
					<span className="block text-muted-foreground text-xs">
						{fmt(g.income)} a year · {g.holdings.length} holding
						{g.holdings.length === 1 ? "" : "s"}
					</span>
				</span>
				<span className="tnum shrink-0 font-medium text-sm">
					{fmt(g.tax)}
					<span className="font-normal text-muted-foreground text-xs">
						{" "}
						tax
					</span>
				</span>
			</button>
			{open && (
				<ul className="mb-2 ml-2 flex flex-col border-border border-l pl-3">
					{g.holdings.map((h) => (
						<HoldingRow
							key={h.id}
							h={h}
							note={ownerOf(h.id)}
							onOpen={() => onOpen(h.id)}
						/>
					))}
				</ul>
			)}
		</li>
	);
}

function Everyone({
	forecast,
	onPick,
}: {
	forecast: TaxForecast;
	onPick: (who: string) => void;
}) {
	const { fmt } = useMoney();
	return (
		<div className="flex flex-col gap-4">
			<Figure
				label="Tax on everyone's holdings"
				value={fmt(forecast.totalTax)}
				strong
			/>
			<ul className="flex flex-col">
				{forecast.people.map((p) => {
					const room = roomState(p);
					return (
						<li
							key={p.id ?? ME}
							className="border-border border-b last:border-b-0"
						>
							<button
								type="button"
								onClick={() => onPick(p.id ?? ME)}
								className="flex min-h-14 w-full cursor-pointer items-center gap-3 py-2 text-left transition-colors hover:bg-secondary/20 active:bg-secondary/40"
							>
								<span className="min-w-0 flex-1">
									<span className="block truncate font-medium text-sm">
										{p.name ?? "Me"}
									</span>
									<span className="block text-muted-foreground text-xs">
										{fmt(p.taxable)} a year taxable
										{room && room.stage !== "taxed"
											? ` · room for ${fmt(p.room?.noTax.left ?? 0)} more with no tax`
											: ""}
									</span>
								</span>
								<span className="tnum shrink-0 font-medium text-sm">
									{fmt(p.tax)}
									<span className="font-normal text-muted-foreground text-xs">
										{" "}
										tax
									</span>
								</span>
								<ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
							</button>
						</li>
					);
				})}
			</ul>
		</div>
	);
}
