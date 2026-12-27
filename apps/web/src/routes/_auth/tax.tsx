import { fyLabelForDate, taxFyChoices } from "@money/shared";
import { istToday } from "@money/shared/notifications";
import { Select } from "@money/ui/components/select";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { TabBar } from "@/components/tab-bar";
import { Checks } from "@/components/tax/checks";
import { Holdings, type Trying } from "@/components/tax/holdings";
import { ImportSheet } from "@/components/tax/import-sheet";
import { type Go, Overview, PastOverview } from "@/components/tax/overview";
import { RegimeTab } from "@/components/tax/regime";
import { usePeople } from "@/lib/people";
import {
	ME,
	openItems,
	placeOf,
	searchOf,
	type Tab,
	type TaxSearch,
	tabsFor,
} from "@/lib/tax-page";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/tax")({
	// Links open a tab, a year or a person; `?holding=<id>` comes from a reminder about money that isn't in the plan.
	validateSearch: searchOf,
	component: TaxPage,
});

const LABEL: Record<Tab, string> = {
	overview: "Overview",
	holdings: "Holdings",
	checks: "Checks",
	regime: "Old vs new",
};

/** The page's frame: which year, which tab and, inside two of them, whose. Each tab loads its own figures. */
function TaxPage() {
	const [today] = useState(istToday);
	const thisFy = fyLabelForDate(today);
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const { people } = usePeople();
	const files = useQuery(orpc.taxFiles.list.queryOptions()).data ?? [];
	const years = [
		...new Set([...taxFyChoices(thisFy), ...files.map((f) => f.fy)]),
	].sort();
	/** Everyone this year; in a past one, whoever has files for it. */
	const peopleIn = (fy: string) =>
		people.filter(
			(p) =>
				fy === thisFy || files.some((f) => f.fy === fy && f.personId === p.id),
		);
	const { fy, tab, who } = placeOf(search, {
		thisFy,
		years,
		people: peopleIn(search.fy ?? thisFy).map((p) => p.id),
	});

	const [trying, setTrying] = useState<Trying>({
		ticked: [],
		toWhom: null,
		sort: "tax",
	});
	const [adding, setAdding] = useState(false);
	const [importing, setImporting] = useState(false);
	const pane = useRef<HTMLElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another tab or year is another view, so it starts at the top
	useEffect(() => {
		pane.current?.scrollTo({ top: 0 });
	}, [tab, fy]);

	/** Replaces the entry, so Back leaves the page instead of walking through its tabs. */
	const move = useCallback(
		(change: (now: TaxSearch) => Record<string, unknown>) =>
			navigate({ search: (now) => searchOf(change(now)), replace: true }),
		[navigate],
	);
	const onWho = useCallback(
		(next: string) => move((now) => ({ ...now, who: next })),
		[move],
	);
	// The editor's link is spent once it closes; what it opened over stays.
	const onClosed = useCallback(
		() =>
			move((now) =>
				now.holding ? { who: now.who, tab: "holdings" } : { ...now },
			),
		[move],
	);
	/** From Overview, which is about the owner, so the tab it opens is too unless it says whose. */
	const go: Go = (to, at) => {
		setAdding(at?.addPerson ?? false);
		if (at?.tick)
			setTrying({
				ticked: at.tick,
				toWhom: at.toWhom ?? null,
				sort: at.sort ?? "tax",
			});
		move(() => ({
			tab: to,
			fy: fy === thisFy ? undefined : fy,
			who: at?.who ?? ME,
		}));
	};

	const mine = useQuery(
		orpc.taxFiles.official.queryOptions({ input: { fy, personId: null } }),
	).data;
	const openImport = () => setImporting(true);
	return (
		// The scroll padding keeps what has the focus clear of whatever is pinned to the foot of the page.
		<main
			ref={pane}
			className={`h-full overflow-y-auto ${tab === "holdings" && trying.ticked.length > 0 ? "scroll-pb-52" : "max-md:scroll-pb-28"}`}
		>
			<div className="mx-auto flex max-w-5xl flex-col gap-8 px-5 py-10 max-md:gap-6 max-md:px-4 max-md:pt-6 max-md:pb-6 sm:px-8 sm:py-14">
				<header className="flex items-center justify-between gap-3">
					<h1 className="font-display font-medium text-3xl tracking-tight">
						Tax
					</h1>
					<Select
						aria-label="Financial year"
						value={fy}
						onValueChange={(next) =>
							move((now) => ({
								...now,
								holding: undefined,
								fy: next === thisFy ? undefined : next,
							}))
						}
						options={years.map((f) => ({ value: f, label: f }))}
						className="h-9 w-auto min-w-[8rem] rounded-md max-md:h-11 max-md:rounded-xl"
					/>
				</header>
				<TabBar
					tabs={tabsFor(fy, thisFy).map((key) => ({
						key,
						label: LABEL[key],
						count: key === "checks" ? openItems(mine?.figures).total : 0,
					}))}
					active={tab}
					onSelect={(key) =>
						move((now) => ({ ...now, holding: undefined, tab: key }))
					}
				/>
				{tab === "overview" &&
					(fy === thisFy ? (
						<Overview fy={fy} today={today} onGo={go} onImport={openImport} />
					) : (
						<PastOverview
							key={fy}
							fy={fy}
							today={today}
							onGo={go}
							onImport={openImport}
						/>
					))}
				{tab === "holdings" && (
					<Holdings
						who={who}
						onWho={onWho}
						trying={trying}
						onTry={(change) => setTrying((t) => ({ ...t, ...change }))}
						adding={adding}
						onAdding={setAdding}
						onAddSalary={() => move((now) => ({ ...now, tab: "regime" }))}
						openId={search.holding}
						onClosed={onClosed}
					/>
				)}
				{tab === "checks" && (
					<Checks
						fy={fy}
						who={who}
						people={peopleIn(fy)}
						onWho={onWho}
						onImport={openImport}
					/>
				)}
				{tab === "regime" && <RegimeTab key={fy} fy={fy} />}
			</div>
			{importing && (
				<ImportSheet
					open
					onClose={() => setImporting(false)}
					onSaved={(saved) =>
						move(() => ({
							tab: "checks",
							fy: saved.fy === thisFy ? undefined : saved.fy,
							who: saved.personId ?? ME,
						}))
					}
				/>
			)}
		</main>
	);
}
