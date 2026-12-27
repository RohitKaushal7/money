import type { OfficialPayer } from "@money/shared";
import { Button } from "@money/ui/components/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FileUp } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { ArmedDelete } from "@/components/armed-delete";
import { HoldingSheet } from "@/components/plan/holding-sheet";
import { useMoney } from "@/lib/currency";
import { haptics } from "@/lib/haptics";
import {
	dayOf,
	incomeDifference,
	payerTitle,
	tdsDifference,
} from "@/lib/official-view";
import { type client, orpc } from "@/utils/orpc";
import { ImportSheet } from "./import-sheet";
import { Block, Figure } from "./parts";
import { LinkPicker, PayerRow } from "./payer-row";

type Official = Awaited<ReturnType<typeof client.taxFiles.official>>;

/**
 * What the tax department has for one person and year, next to the holdings: tax already taken, what is left to
 * cover, and the payers and holdings that don't line up. Each is settled once and remembered. Nothing here changes a
 * holding or any figure elsewhere.
 */
export function OfficialSection({
	fy,
	personId,
	personName,
	onShow,
}: {
	fy: string;
	/** null = the owner */
	personId: string | null;
	personName: string | null;
	/** after an import: go to whose it was, and its year */
	onShow: (at: { personId: string | null; fy: string }) => void;
}) {
	const official = useQuery(
		orpc.taxFiles.official.queryOptions({
			input: { fy, personId: personId === null ? null : Number(personId) },
		}),
	);
	// Mounted only while open, so the file, its password and its PAN are gone the moment it closes.
	const [importing, setImporting] = useState(false);
	const data = official.data;
	const { ais, itr } = data?.files ?? {};
	const none = data !== undefined && !ais && !itr;

	return (
		<section className="flex flex-col gap-5">
			<div className="flex flex-wrap items-end justify-between gap-3">
				<div className="flex flex-col gap-0.5">
					<h2 className="font-display font-medium text-xl">Official figures</h2>
					<p className="text-muted-foreground text-sm">
						{none || !data
							? `What the tax department has${personName ? ` on ${personName}` : ""} for ${fy}`
							: [
									ais &&
										`AIS${ais.reportedTo ? `, up to ${dayOf(ais.reportedTo)}` : ""}`,
									itr && "filed return",
								]
									.filter(Boolean)
									.join(" · ")}
					</p>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="max-md:min-h-11"
					onClick={() => setImporting(true)}
				>
					<FileUp className="size-3.5" /> Import AIS or ITR
				</Button>
			</div>

			{official.isError && !data && (
				<p role="alert" className="text-sm">
					The official figures couldn't be loaded: {official.error.message}
				</p>
			)}
			{none && (
				<p className="text-pretty rounded-xl border border-border border-dashed px-4 py-3 text-muted-foreground text-sm">
					Import the AIS to see the tax already deducted and check your holdings
					against it. On incometax.gov.in, open AIS and download the JSON.
				</p>
			)}
			{data?.figures && <Ais data={data} personName={personName} />}
			{data?.returned && <Returned data={data} />}
			{data && !none && <Files data={data} personId={personId} />}

			{importing && (
				<ImportSheet
					open
					onClose={() => setImporting(false)}
					onSaved={onShow}
				/>
			)}
		</section>
	);
}

/** Every write here only settles a difference, so they share one way of finishing. */
function useSettle() {
	const qc = useQueryClient();
	const done = {
		onSuccess: () => {
			haptics.saved();
			qc.invalidateQueries();
		},
		onError: (e: Error) => toast.error(`Not saved: ${e.message}`),
	};
	return {
		link: useMutation({ ...orpc.taxFiles.link.mutationOptions(), ...done }),
		ignore: useMutation({ ...orpc.taxFiles.ignore.mutationOptions(), ...done }),
		fine: useMutation({ ...orpc.taxFiles.fine.mutationOptions(), ...done }),
	};
}

function Ais({
	data,
	personName,
}: {
	data: Official;
	personName: string | null;
}) {
	const { fmt } = useMoney();
	const { figures: f, cover, files } = data;
	const settle = useSettle();
	const qc = useQueryClient();
	const all = useQuery(orpc.plan.investments.queryOptions()).data ?? [];
	const [linking, setLinking] = useState<string | null>(null);
	const [ignoring, setIgnoring] = useState<string | null>(null);
	const [adding, setAdding] = useState<{ p: OfficialPayer; n: number } | null>(
		null,
	);
	const add = useMutation({
		...orpc.plan.addInvestment.mutationOptions(),
		onError: (e: Error) => toast.error(`Not saved: ${e.message}`),
	});
	if (!f) return null;

	const theirs = all.filter(
		(h) =>
			(h.ownerId ?? null) === data.personId &&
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
	const busy = settle.link.isPending || settle.ignore.isPending;
	const save = (p: OfficialPayer, holdingIds: number[]) => {
		if (!p.link) return;
		settle.link.mutate({ links: [{ payerId: Number(p.link.id), holdingIds }] });
		setLinking(null);
	};
	const upTo = files.ais?.reportedTo ? dayOf(files.ais.reportedTo) : null;

	const picker = (p: OfficialPayer) =>
		linking === p.link?.id && (
			<LinkPicker
				holdings={theirs}
				chosen={p.holdingIds}
				busy={busy}
				onSave={(ids) => save(p, ids)}
				onCancel={() => setLinking(null)}
			/>
		);

	return (
		<div className="flex flex-col gap-6">
			<div className="grid grid-cols-3 gap-4 max-md:grid-cols-2">
				<Figure label="Interest reported" value={fmt(f.interest)} />
				<Figure label="Tax deducted, salary aside" value={fmt(f.tds)} />
				{cover && (
					<div className="max-md:col-span-2">
						<Figure
							label="Still to cover"
							value={fmt(Math.round(cover.left))}
							strong
						/>
					</div>
				)}
			</div>
			{cover && (
				<p className="-mt-3 text-pretty text-muted-foreground text-xs">
					Of {fmt(Math.round(cover.tax))} tax this year on income besides your
					salary
					{(cover.taken > 0 || cover.paid > 0) &&
						`, after ${[
							cover.taken > 0 && `${fmt(cover.taken)} deducted`,
							cover.paid > 0 && `${fmt(cover.paid)} you have paid`,
						]
							.filter(Boolean)
							.join(" and ")}`}
					. Before any more is deducted, and leaving out tax on share and fund
					gains.
				</p>
			)}
			{personName && f.tds > 0 && (
				<p className="-mt-3 text-muted-foreground text-xs">
					{data.clubbed
						? `Some of what ${personName} holds is taxed as yours, so its tax counts on your side.`
						: `If ${personName} owes no tax, this comes back when they file a return.`}
				</p>
			)}

			{f.compared === "just_ended" && (
				<p className="text-muted-foreground text-sm">
					Compared with your holdings today.
				</p>
			)}

			{suggested.length > 0 && (
				<Block
					title={`${suggested.length} payer${suggested.length === 1 ? " looks" : "s look"} like your holdings`}
					hint="Say so once and it's remembered"
					action={
						suggested.length > 1 && (
							<Button
								type="button"
								size="sm"
								className="max-md:min-h-11"
								disabled={busy}
								onClick={() =>
									settle.link.mutate({
										links: suggested.flatMap((p) =>
											p.link
												? [
														{
															payerId: Number(p.link.id),
															holdingIds: p.holdingIds.map(Number),
														},
													]
												: [],
										),
									})
								}
							>
								Link all {suggested.length}
							</Button>
						)
					}
				>
					<ul>
						{suggested.map((p) => (
							<PayerRow key={p.payer} p={p} holdings={nameOf(p.holdingIds)}>
								{picker(p) || (
									<Actions>
										<Act
											onClick={() => save(p, p.holdingIds.map(Number))}
											disabled={busy}
										>
											Yes, link
										</Act>
										<Act quiet onClick={() => setLinking(p.link?.id ?? null)}>
											Another one
										</Act>
										<Act quiet disabled={busy} onClick={() => save(p, [])}>
											None of them
										</Act>
									</Actions>
								)}
							</PayerRow>
						))}
					</ul>
				</Block>
			)}

			{unmatched.length > 0 && (
				<Block
					title={`${unmatched.length} payer${unmatched.length === 1 ? " isn't" : "s aren't"} in your holdings`}
				>
					<ul>
						{unmatched.map((p) => (
							<PayerRow key={p.payer} p={p} holdings={[]}>
								{picker(p) ||
									(ignoring === p.link?.id ? (
										<Actions>
											<span className="text-muted-foreground text-sm">
												Why?
											</span>
											{(
												[
													["gone", "Sold or matured"],
													["not_mine", "Not mine"],
													["other", "Another reason"],
												] as const
											).map(([reason, label]) => (
												<Act
													key={reason}
													disabled={busy}
													onClick={() => {
														settle.ignore.mutate({
															payerId: Number(p.link?.id),
															reason,
														});
														setIgnoring(null);
													}}
												>
													{label}
												</Act>
											))}
											<Act quiet onClick={() => setIgnoring(null)}>
												Cancel
											</Act>
										</Actions>
									) : (
										<Actions>
											<Act onClick={() => setLinking(p.link?.id ?? null)}>
												Link
											</Act>
											<Act
												onClick={() =>
													setAdding((a) => ({ p, n: (a?.n ?? 0) + 1 }))
												}
											>
												Add holding
											</Act>
											<Act
												quiet
												onClick={() => setIgnoring(p.link?.id ?? null)}
											>
												Ignore
											</Act>
										</Actions>
									))}
							</PayerRow>
						))}
					</ul>
				</Block>
			)}

			{f.missing.length > 0 && (
				<Block
					title={`${f.missing.length} holding${f.missing.length === 1 ? " isn't" : "s aren't"} in the AIS${upTo && f.compared === "current" ? ` up to ${upTo}` : ""}`}
					hint="Bought since, or no tax deducted yet?"
				>
					<ul>
						{f.missing.map((h) => (
							<li
								key={h.id}
								className="flex min-h-12 items-center justify-between gap-3 border-border border-b py-1.5 last:border-b-0"
							>
								<span className="min-w-0 break-words text-sm">{h.name}</span>
								<Act
									disabled={settle.fine.isPending}
									onClick={() =>
										settle.fine.mutate({
											fy: data.fy,
											personId:
												data.personId === null ? null : Number(data.personId),
											holdingId: Number(h.id),
											fine: true,
										})
									}
								>
									Fine
								</Act>
							</li>
						))}
					</ul>
				</Block>
			)}

			{f.bankLater && (
				<p className="text-muted-foreground text-sm">
					Banks report FD and savings interest after March. An AIS downloaded
					from July has it.
				</p>
			)}

			<div className="flex flex-col">
				{matched.length > 0 && (
					<Fold
						title={`${matched.length} payer${matched.length === 1 ? " matches" : "s match"} your holdings`}
					>
						{matched.map((p) => (
							<PayerRow key={p.payer} p={p} holdings={nameOf(p.holdingIds)}>
								{picker(p) || (
									<Actions>
										<Act quiet onClick={() => setLinking(p.link?.id ?? null)}>
											Change
										</Act>
									</Actions>
								)}
							</PayerRow>
						))}
					</Fold>
				)}
				{ignored.length > 0 && (
					<Fold title={`${ignored.length} ignored`}>
						{ignored.map((p) => (
							<PayerRow key={p.payer} p={p} holdings={[]}>
								<Actions>
									<Act
										quiet
										disabled={busy}
										onClick={() =>
											settle.ignore.mutate({
												payerId: Number(p.link?.id),
												reason: null,
											})
										}
									>
										Stop ignoring
									</Act>
								</Actions>
							</PayerRow>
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
					</Fold>
				)}
			</div>
			{data.unread.length > 0 && (
				<p className="text-muted-foreground text-xs">
					Not counted, as the file gives no details:{" "}
					{data.unread
						.map((u) => `${payerTitle(u.name)} (${fmt(u.amount)})`)
						.join(", ")}
				</p>
			)}

			{adding && (
				<AddFor
					key={adding.n}
					payer={adding.p}
					ownerId={data.personId}
					pending={add.isPending}
					onClose={() => setAdding(null)}
					onSave={async (draft) => {
						const { p } = adding;
						setAdding(null);
						try {
							const made = await add.mutateAsync(draft);
							// The new holding is what the payer pays for, unless it was put in someone else's name.
							if (p.link && (made.ownerId ?? null) === data.personId)
								settle.link.mutate({
									links: [
										{
											payerId: Number(p.link.id),
											holdingIds: [Number(made.id)],
										},
									],
								});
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

type HoldingDraft = Parameters<Parameters<typeof HoldingSheet>[0]["onSave"]>[0];

function AddFor({
	payer,
	ownerId,
	pending,
	onSave,
	onClose,
}: {
	payer: OfficialPayer;
	ownerId: string | null;
	pending: boolean;
	onSave: (draft: HoldingDraft) => void;
	onClose: () => void;
}) {
	return (
		<HoldingSheet
			open
			defaults={{
				ownerId: ownerId ?? undefined,
				countsInPlan: ownerId === null,
				name: payerTitle(payer.payer),
				type: payer.income.some((i) => i.category === "deposit")
					? "fd"
					: "bond",
			}}
			pending={pending}
			onSave={onSave}
			onClose={onClose}
		/>
	);
}

function Actions({ children }: { children: ReactNode }) {
	return <div className="flex flex-wrap items-center gap-1.5">{children}</div>;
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
			className="shrink-0 max-md:min-h-11"
			disabled={disabled}
			onClick={onClick}
		>
			{children}
		</Button>
	);
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
	const [open, setOpen] = useState(false);
	return (
		<div className="flex flex-col">
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				className="flex min-h-11 cursor-pointer items-center gap-2 text-left text-muted-foreground text-sm hover:text-foreground"
			>
				<ChevronRight
					className={`size-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
				/>
				{title}
			</button>
			{open && <ul className="pl-6">{children}</ul>}
		</div>
	);
}

function Returned({ data }: { data: Official }) {
	const { fmt } = useMoney();
	const { returned: r, differences: d } = data;
	if (!r) return null;
	const lines = d && [
		...d.tds.map((t) => tdsDifference(t, fmt)),
		...d.income.map((i) => incomeDifference(i, d.commission, fmt)),
	];
	return (
		<Block
			title="The return that was filed"
			hint={`${r.regime === "new" ? "New" : "Old"} regime`}
		>
			<div className="flex flex-col gap-4 pt-2">
				<div className="grid grid-cols-4 gap-4 max-md:grid-cols-2">
					<Figure label="Total income" value={fmt(r.totalIncome)} />
					<Figure label="Tax" value={fmt(r.tax)} />
					<Figure
						label="Deducted or paid before"
						value={fmt(r.tds + r.taxPaid)}
					/>
					{r.balance < 0 ? (
						<Figure label="Refund" value={fmt(-r.balance)} />
					) : (
						<Figure label="Paid on filing" value={fmt(r.balance)} />
					)}
				</div>
				{lines &&
					(lines.length === 0 ? (
						<p className="text-sm">The AIS and the return agree.</p>
					) : (
						<ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm">
							{lines.map((l) => (
								<li key={l}>{l}</li>
							))}
						</ul>
					))}
			</div>
		</Block>
	);
}

/** The files behind the figures: whose they were saved as, and the way out if that was wrong. */
function Files({
	data,
	personId,
}: {
	data: Official;
	personId: string | null;
}) {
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
	const files = [data.files.ais, data.files.itr].filter((f) => f !== null);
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
								personId: personId === null ? null : Number(personId),
							})
						}
						className="max-md:min-h-11"
					/>
				</li>
			)}
		</Fold>
	);
}
