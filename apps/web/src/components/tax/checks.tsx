import type { OfficialPayer } from "@money/shared";
import { Button } from "@money/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@money/ui/components/dropdown-menu";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Ellipsis, FileUp } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArmedDelete } from "@/components/armed-delete";
import { HoldingSheet } from "@/components/plan/holding-sheet";
import { useMoney } from "@/lib/currency";
import { haptics } from "@/lib/haptics";
import { commissionExplains, dayOf, payerTitle } from "@/lib/official-view";
import { ME, openItems } from "@/lib/tax-page";
import { type client, orpc } from "@/utils/orpc";
import { Ends, Meter } from "./bars";
import { Fold, WhoPicker } from "./parts";
import { LinkPicker, PayerRow } from "./payer-row";

type Official = Awaited<ReturnType<typeof client.taxFiles.official>>;
type Reason = "gone" | "not_mine" | "other";

/**
 * Whether the tax department and the owner agree: this year, payers against holdings as a list that shrinks; a filed
 * year, the return against the AIS. Settling something changes no holding and no figure elsewhere.
 */
export function Checks({
	fy,
	who,
	people,
	onWho,
	onImport,
}: {
	fy: string;
	/** a person's id or {@link ME} */
	who: string;
	/** the people who can be chosen here */
	people: { id: string; name: string }[];
	onWho: (who: string) => void;
	onImport: () => void;
}) {
	const person = people.find((p) => p.id === who);
	const official = useQuery(
		orpc.taxFiles.official.queryOptions({
			input: { fy, personId: person ? Number(person.id) : null },
		}),
	);
	const o = official.data;
	const none = o && !o.files.ais && !o.files.itr;
	return (
		<section className="flex flex-col gap-6">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<WhoPicker
					options={[
						{ key: ME, label: "Me" },
						...people.map((p) => ({ key: p.id, label: p.name })),
					]}
					value={person?.id ?? ME}
					onChange={onWho}
				/>
				{!none && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="ml-auto max-md:min-h-11"
						onClick={onImport}
					>
						<FileUp className="size-3.5" /> Import AIS or ITR
					</Button>
				)}
			</div>
			{!o && (
				<p
					role={official.isError ? "alert" : undefined}
					className="text-muted-foreground text-sm"
				>
					{official.isError
						? `This couldn't be loaded: ${official.error.message}`
						: "Loading…"}
				</p>
			)}
			{none && (
				<div className="flex flex-col items-start gap-4 rounded-2xl border border-border border-dashed px-5 py-6">
					<p className="text-pretty text-sm">
						Import {person ? `${person.name}'s` : "your"} AIS for {fy} to check
						it against the holdings. On incometax.gov.in, open AIS and download
						the JSON.
					</p>
					<Button type="button" onClick={onImport}>
						<FileUp className="size-4" /> Import AIS or ITR
					</Button>
				</div>
			)}
			{o?.differences && <Compared o={o} />}
			{o && !none && !o.differences && !o.figures?.compared && (
				<p className="text-pretty text-sm">
					{o.files.itr
						? `Import the AIS for ${fy} too, to see whether the return agrees with it.`
						: `Import the return you filed for ${fy}, to see whether it agrees with the AIS.`}
				</p>
			)}
			{o?.figures && (
				<Payers
					key={`${o.fy}:${o.personId ?? ME}`}
					o={o}
					personName={person?.name ?? null}
				/>
			)}
			{o && !none && <Files o={o} />}
		</section>
	);
}

/** Every write here only settles something, so they share one way of finishing. */
function useSettle() {
	const qc = useQueryClient();
	const done = {
		onSuccess: () => {
			haptics.saved();
			qc.invalidateQueries();
		},
		onError: (e: Error) => toast.error(`Not saved: ${e.message}`),
	};
	const link = useMutation({
		...orpc.taxFiles.link.mutationOptions(),
		...done,
	});
	const ignore = useMutation({
		...orpc.taxFiles.ignore.mutationOptions(),
		...done,
	});
	const fine = useMutation({
		...orpc.taxFiles.fine.mutationOptions(),
		...done,
	});
	return {
		busy: link.isPending || ignore.isPending || fine.isPending,
		link: (links: { p: OfficialPayer; ids: string[] }[]) =>
			link.mutate({
				links: links.flatMap(({ p, ids }) =>
					p.link
						? [{ payerId: Number(p.link.id), holdingIds: ids.map(Number) }]
						: [],
				),
			}),
		ignore: (p: OfficialPayer, reason: Reason | null) =>
			p.link && ignore.mutate({ payerId: Number(p.link.id), reason }),
		fine: fine.mutate,
	};
}

function Payers({ o, personName }: { o: Official; personName: string | null }) {
	const { fmt } = useMoney();
	const qc = useQueryClient();
	const settle = useSettle();
	const all = useQuery(orpc.plan.investments.queryOptions()).data ?? [];
	/** the payer whose holdings are being picked */
	const [linking, setLinking] = useState<string | null>(null);
	const [adding, setAdding] = useState<{ p: OfficialPayer; n: number } | null>(
		null,
	);
	const add = useMutation({
		...orpc.plan.addInvestment.mutationOptions(),
		onError: (e: Error) => toast.error(`Not saved: ${e.message}`),
	});
	const f = o.figures;
	const todo = useRef<HTMLUListElement>(null);
	const head = useRef<HTMLHeadingElement>(null);
	/** whether something was settled here, so that arriving never moves the focus */
	const used = useRef(false);
	const open = openItems(f);
	// When a row is settled and goes, the keyboard moves to the one that took its place.
	const at = useRef(0);
	const total = open.total;
	/** the list as it stands; settling something changes it, even when the count stays */
	const list = [
		...(f?.payers ?? []).flatMap((p) =>
			p.status === "suggested" || p.status === "unmatched"
				? [`${p.status}:${p.payer}`]
				: [],
		),
		...(f?.missing ?? []).map((h) => h.id),
	].join("|");
	const before = useRef(list);
	useEffect(() => {
		// only when the focus went with the row, or is still in the list
		const now = document.activeElement;
		const free = !now || now === document.body || todo.current?.contains(now);
		if (list !== before.current && used.current && free) {
			used.current = false;
			const rows = [
				...(todo.current?.querySelectorAll<HTMLElement>("[data-item]") ?? []),
			];
			const next = rows[Math.min(at.current, rows.length - 1)] ?? head.current;
			next?.focus({ preventScroll: true });
		}
		before.current = list;
	}, [list]);
	const using = (row: number) => () => {
		at.current = row;
		used.current = true;
	};
	if (!f) return null;

	const theirs = all.filter(
		(h) =>
			(h.ownerId ?? null) === o.personId &&
			h.incomeClass === "income" &&
			!h.taxFree,
	);
	const nameOf = (ids: string[]) =>
		ids.flatMap((id) => all.find((h) => h.id === id)?.name ?? []);
	const by = (status: OfficialPayer["status"]) =>
		f.payers.filter((p) => p.status === status);
	const suggested = by("suggested");
	const unmatched = by("unmatched");
	const matched = by("linked");
	const ignored = by("ignored");
	const compared = suggested.length + unmatched.length + matched.length;
	const upTo = o.files.ais?.reportedTo ? dayOf(o.files.ais.reportedTo) : null;
	const setFine = (holdingId: string, fine: boolean) =>
		settle.fine({
			fy: o.fy,
			personId: o.personId === null ? null : Number(o.personId),
			holdingId: Number(holdingId),
			fine,
		});
	const picker = (p: OfficialPayer) =>
		linking === p.link?.id && (
			<LinkPicker
				holdings={theirs}
				chosen={p.holdingIds}
				busy={settle.busy}
				onSave={(ids) => {
					settle.link([{ p, ids: ids.map(String) }]);
					setLinking(null);
				}}
				onCancel={() => setLinking(null)}
			/>
		);
	const pick = (p: OfficialPayer) => setLinking(p.link?.id ?? null);

	return (
		<div className="flex flex-col gap-6">
			{f.compared !== null && (
				<div className="flex flex-col gap-2">
					<div className="flex items-baseline justify-between gap-3">
						<h2
							ref={head}
							tabIndex={-1}
							className="font-display font-medium text-2xl outline-none"
						>
							{total > 0
								? `${total} to settle`
								: f.payers.length === 0
									? "Nothing reported yet"
									: "All settled"}
						</h2>
						<span className="text-muted-foreground text-sm">
							{upTo && `AIS up to ${upTo}`}
						</span>
					</div>
					{compared > 0 && (
						<>
							<Meter used={matched.length} limit={compared} />
							<Ends
								from={`${matched.length} of ${compared} payers matched`}
								to={
									f.compared === "just_ended" ? "with your holdings today" : ""
								}
							/>
						</>
					)}
				</div>
			)}

			{total > 0 && (
				<div className="flex flex-col gap-2">
					{suggested.length > 1 && (
						<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-secondary/60 px-4 py-3">
							<span className="text-sm">
								{suggested.length} look like your holdings
							</span>
							<Button
								type="button"
								size="sm"
								className="max-md:min-h-11"
								disabled={settle.busy}
								onClick={() => {
									using(0)();
									settle.link(suggested.map((p) => ({ p, ids: p.holdingIds })));
								}}
							>
								Link all {suggested.length}
							</Button>
						</div>
					)}
					<ul ref={todo} className="flex flex-col">
						{suggested.map((p, i) => (
							<Item
								key={p.payer}
								onUse={using(i)}
								mark="="
								title={payerTitle(p.payer)}
								amount={fmt(p.amount)}
								says={`Is this ${nameOf(p.holdingIds).join(" and ")}?`}
								worry={p.worthACheck}
								expected={p.expected}
								more={[["Another one", () => pick(p)]]}
								below={picker(p)}
							>
								<Act
									disabled={settle.busy}
									onClick={() => settle.link([{ p, ids: p.holdingIds }])}
								>
									Yes, link
								</Act>
								<Act
									disabled={settle.busy}
									onClick={() => settle.link([{ p, ids: [] }])}
								>
									None of them
								</Act>
							</Item>
						))}
						{unmatched.map((p, i) => (
							<Item
								key={p.payer}
								onUse={using(suggested.length + i)}
								mark="?"
								title={payerTitle(p.payer)}
								amount={fmt(p.amount)}
								says="Paid interest, but isn't in the holdings"
								more={[
									[
										"Add holding",
										() => setAdding((a) => ({ p, n: (a?.n ?? 0) + 1 })),
									],
									[
										personName ? `Not ${personName}'s` : "Not mine",
										() => settle.ignore(p, "not_mine"),
									],
									["Another reason", () => settle.ignore(p, "other")],
								]}
								below={picker(p)}
							>
								<Act
									disabled={settle.busy}
									onClick={() => settle.ignore(p, "gone")}
								>
									Sold or matured
								</Act>
								<Act disabled={settle.busy} onClick={() => pick(p)}>
									Link
								</Act>
							</Item>
						))}
						{f.missing.map((h, i) => (
							<Item
								key={h.id}
								onUse={using(suggested.length + unmatched.length + i)}
								mark="–"
								title={h.name}
								says={
									f.compared === "just_ended"
										? "In the holdings, but not in the AIS"
										: "Not in the AIS. Bought since, or no TDS yet?"
								}
							>
								<Act disabled={settle.busy} onClick={() => setFine(h.id, true)}>
									Fine
								</Act>
							</Item>
						))}
					</ul>
				</div>
			)}
			{total === 0 && f.compared !== null && f.payers.length > 0 && (
				<p className="flex items-center gap-2 text-sm">
					<CircleCheck
						className="size-5"
						style={{ color: "var(--covered)" }}
						aria-hidden="true"
					/>
					The AIS and the holdings line up.
				</p>
			)}
			{f.bankLater && (
				<p className="text-muted-foreground text-sm">
					Banks report FD and savings interest after March. An AIS downloaded
					from July has it.
				</p>
			)}
			{personName && f.tds > 0 && (
				<p className="text-muted-foreground text-sm">
					{o.clubbed
						? `Some of what ${personName} holds is taxed as yours, so its TDS counts on your side.`
						: `${fmt(f.tds)} has been deducted. If ${personName} owes no tax, it comes back when they file a return.`}
				</p>
			)}

			<div className="flex flex-col">
				{matched.length > 0 && (
					<Fold title={`Matched (${matched.length})`}>
						{matched.map((p) => (
							<PayerRow key={p.payer} p={p} holdings={nameOf(p.holdingIds)}>
								{picker(p) || (
									<span>
										<Act quiet onClick={() => pick(p)}>
											Change
										</Act>
									</span>
								)}
							</PayerRow>
						))}
					</Fold>
				)}
				{ignored.length > 0 && (
					<Fold title={`Set aside (${ignored.length})`}>
						{ignored.map((p) => (
							<PayerRow
								key={p.payer}
								p={p}
								holdings={[
									p.link?.ignored === "gone"
										? "sold or matured"
										: p.link?.ignored === "not_mine"
											? "not mine"
											: "another reason",
								]}
							>
								<span>
									<Act
										quiet
										disabled={settle.busy}
										onClick={() => settle.ignore(p, null)}
									>
										Put it back
									</Act>
								</span>
							</PayerRow>
						))}
					</Fold>
				)}
				{f.fine.length > 0 && (
					<Fold title={`Marked fine (${f.fine.length})`}>
						{f.fine.map((h) => (
							<li
								key={h.id}
								className="flex min-h-11 items-center justify-between gap-3 border-border border-b text-sm last:border-b-0"
							>
								{h.name}
								<Act
									quiet
									disabled={settle.busy}
									onClick={() => setFine(h.id, false)}
								>
									Undo
								</Act>
							</li>
						))}
					</Fold>
				)}
				{f.payers.length > 0 && (
					<Fold title={`Everything reported (${f.payers.length})`}>
						{f.payers.map((p) => (
							<PayerRow
								key={p.payer}
								p={{ ...p, status: "not_compared", expected: null }}
								holdings={[]}
							/>
						))}
						{o.unread.length > 0 && (
							<li className="py-2 text-muted-foreground text-xs">
								Not counted, as the file gives no details:{" "}
								{o.unread
									.map((u) => `${payerTitle(u.name)} (${fmt(u.amount)})`)
									.join(", ")}
							</li>
						)}
					</Fold>
				)}
			</div>

			{adding && (
				<HoldingSheet
					key={adding.n}
					open
					defaults={{
						ownerId: o.personId ?? undefined,
						countsInPlan: o.personId === null,
						name: payerTitle(adding.p.payer),
						type: adding.p.income.some((i) => i.category === "deposit")
							? "fd"
							: "bond",
					}}
					pending={add.isPending}
					onClose={() => setAdding(null)}
					onSave={async (draft) => {
						const { p } = adding;
						setAdding(null);
						try {
							const made = await add.mutateAsync(draft);
							// The new holding is what the payer pays for, unless it was put in someone else's name.
							if ((made.ownerId ?? null) === o.personId)
								settle.link([{ p, ids: [made.id] }]);
						} catch {
							// said by the mutation
						} finally {
							qc.invalidateQueries();
						}
					}}
				/>
			)}
		</div>
	);
}

/** One thing to settle: what it is, and the answers. The likely ones are buttons; the rest are under More. */
function Item({
	mark,
	title,
	amount,
	says,
	worry,
	expected,
	more,
	below,
	onUse,
	children,
}: {
	mark: string;
	title: string;
	amount?: string;
	says: string;
	worry?: boolean;
	expected?: number | null;
	more?: [label: string, act: () => void][];
	/** the holding picker, in place of the buttons */
	below?: ReactNode;
	/** something in it was pressed, its menu included */
	onUse: () => void;
	children: ReactNode;
}) {
	const { fmt } = useMoney();
	const about =
		expected && expected > 0
			? `about ${fmt(Math.round(expected))} at today's rate`
			: null;
	return (
		<li
			data-item
			onClickCapture={onUse}
			tabIndex={-1}
			className="flex gap-3 border-border border-b py-3 outline-none last:border-b-0 focus-visible:bg-secondary/40"
		>
			<span
				aria-hidden="true"
				className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--uncovered)]/20 font-semibold"
			>
				{mark}
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-2.5">
				<div className="flex items-start justify-between gap-3">
					<span className="min-w-0">
						<span className="block break-words font-medium text-sm">
							{title}
						</span>
						<span className="block text-pretty text-muted-foreground text-sm">
							{says}
							{worry && about && ` It's ${about}, so worth a check.`}
						</span>
					</span>
					{amount && <span className="tnum shrink-0 text-sm">{amount}</span>}
				</div>
				{below || (
					<div className="flex flex-wrap items-center gap-1.5">
						{children}
						{more && (
							<DropdownMenu>
								<DropdownMenuTrigger
									render={
										<Button
											type="button"
											variant="ghost"
											size="sm"
											aria-label={`More for ${title}`}
											className="max-md:min-h-11 max-md:min-w-11"
										/>
									}
								>
									<Ellipsis className="size-4" />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" className="min-w-44">
									{about && !worry && (
										<p className="px-2 py-1.5 text-muted-foreground text-xs">
											{about}
										</p>
									)}
									{more.map(([label, act]) => (
										<DropdownMenuItem
											key={label}
											onClick={act}
											className="max-md:min-h-11"
										>
											{label}
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</div>
				)}
			</div>
		</li>
	);
}

function Act({
	children,
	onClick,
	disabled,
	quiet,
}: {
	children: ReactNode;
	onClick: () => void;
	disabled?: boolean;
	quiet?: boolean;
}) {
	return (
		<Button
			type="button"
			variant={quiet ? "ghost" : "outline"}
			size="sm"
			className={`shrink-0 max-md:min-h-11 ${quiet ? "-mx-3" : ""}`}
			disabled={disabled}
			onClick={onClick}
		>
			{children}
		</Button>
	);
}

const KIND = {
	salary: "Salary",
	interest: "Interest",
	dividends: "Dividends",
} as const;

/** A filed year: where the return and the AIS differ, side by side. */
function Compared({ o }: { o: Official }) {
	const { fmt } = useMoney();
	const d = o.differences;
	if (!d) return null;
	const rows = [
		...d.income.map((i) => ({
			key: i.kind,
			label: KIND[i.kind],
			filed: i.filed,
			ais: i.reported,
		})),
		...d.tds.map((t) => ({
			key: t.tan,
			label: `TDS, ${t.payer ? payerTitle(t.payer) : t.tan}`,
			filed: t.claimed,
			ais: t.reported,
		})),
	];
	if (rows.length === 0)
		return (
			<p className="flex items-center gap-2">
				<CircleCheck
					className="size-5"
					style={{ color: "var(--covered)" }}
					aria-hidden="true"
				/>
				The return and the AIS agree.
			</p>
		);
	return (
		<div className="flex flex-col gap-3">
			<h2 className="font-display font-medium text-2xl">
				{rows.length} difference{rows.length === 1 ? "" : "s"}
			</h2>
			<div className="overflow-x-auto">
				<table className="tnum w-full text-sm [&_td]:whitespace-nowrap">
					<thead>
						<tr className="border-border border-b text-muted-foreground text-xs">
							<th scope="col" className="py-2 text-left font-normal">
								<span className="sr-only">What</span>
							</th>
							<th scope="col" className="py-2 pl-3 text-right font-normal">
								Return
							</th>
							<th scope="col" className="py-2 pl-3 text-right font-normal">
								AIS
							</th>
							<th scope="col" className="py-2 pl-3 text-right font-normal">
								Difference
							</th>
						</tr>
					</thead>
					<tbody>
						{rows.map((r) => (
							<tr
								key={r.key}
								className="border-border border-b last:border-b-0"
							>
								<th scope="row" className="py-2.5 text-left font-normal">
									{r.label}
								</th>
								<td className="py-2.5 pl-3 text-right">{fmt(r.filed)}</td>
								<td className="py-2.5 pl-3 text-right">{fmt(r.ais)}</td>
								<td className="py-2.5 pl-3 text-right font-medium">
									{r.filed > r.ais ? "+" : "−"}
									{fmt(Math.abs(r.filed - r.ais))}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{commissionExplains(d.income, d.commission) && (
				<p className="text-pretty text-muted-foreground text-sm">
					{fmt(d.commission)} of commission or other income in the AIS may be
					counted under interest in the return.
				</p>
			)}
		</div>
	);
}

/** The files behind this: whose they were saved as, and the way out if that was wrong. */
function Files({ o }: { o: Official }) {
	const qc = useQueryClient();
	const done = {
		onSuccess: () => qc.invalidateQueries(),
		onError: (e: Error) => toast.error(`Not deleted: ${e.message}`),
	};
	const remove = useMutation({
		...orpc.taxFiles.remove.mutationOptions(),
		...done,
	});
	const notMine = useMutation({
		...orpc.taxFiles.notMine.mutationOptions(),
		...done,
	});
	const files = [o.files.ais, o.files.itr].filter((f) => f !== null);
	const pan = files[0]?.panMasked;
	return (
		<Fold title="Files">
			{files.map((f) => (
				<li
					key={f.id}
					className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 border-border border-b py-1.5 text-sm"
				>
					<span>
						{f.kind === "ais" ? "AIS" : "Filed return"}
						<span className="text-muted-foreground text-xs">
							{f.fileDate && ` · made ${dayOf(f.fileDate)}`} · imported{" "}
							{dayOf(f.importedOn)}
						</span>
					</span>
					<ArmedDelete
						label="Delete"
						title={f.kind === "ais" ? "Delete the AIS" : "Delete the return"}
						size="sm"
						disabled={remove.isPending}
						onConfirm={() => remove.mutate({ id: Number(f.id) })}
						className="max-md:min-h-11"
					/>
				</li>
			))}
			{pan && (
				<li className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-1.5 text-sm">
					<span className="text-muted-foreground">
						Saved under PAN {pan}. Someone else's?
					</span>
					<ArmedDelete
						label="Forget all their files and this PAN"
						title="Forget all their files and this PAN"
						size="sm"
						disabled={notMine.isPending}
						onConfirm={() =>
							notMine.mutate({
								personId: o.personId === null ? null : Number(o.personId),
							})
						}
						className="max-md:min-h-11"
					/>
				</li>
			)}
		</Fold>
	);
}
