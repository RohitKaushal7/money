import { todayISODate } from "@money/shared";
import { Button } from "@money/ui/components/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArmedDelete } from "@/components/armed-delete";
import { DateInput } from "@/components/date-input";
import {
	Field,
	PHONE_FORM,
	Section,
	TextInput,
} from "@/components/settings/section";
import { TabBar } from "@/components/tab-bar";
import { useIsAdmin } from "@/lib/admin";
import { useMoney } from "@/lib/currency";
import {
	formatDate,
	formatDateTime,
	formatRate,
	formatRelativeTime,
} from "@/lib/format";
import {
	MCP_CLIENTS,
	type McpClient,
	mcpSetup,
	mcpUrl,
} from "@/lib/mcp-connect";
import { usePeople } from "@/lib/people";
import { orpc } from "@/utils/orpc";

export function McpTab() {
	return (
		<>
			<Connect />
			<Tokens />
			<RecentChanges />
		</>
	);
}

type Scope = "read" | "read_write";

const SCOPE_LABEL: Record<Scope, string> = {
	read: "Read only",
	read_write: "Read and write",
};

const asMs = (d: Date | string | number | null | undefined) =>
	d == null ? null : new Date(d).getTime();

/** A copy-to-clipboard button that says it worked. Clipboard access can be refused, so that is a toast too. */
function CopyButton({ text, label }: { text: string; label: string }) {
	const [done, setDone] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	// "Copied" reverts after a moment; a button removed before then (the token dismissed) cancels it.
	useEffect(() => () => clearTimeout(timer.current), []);
	return (
		<Button
			type="button"
			size="sm"
			variant="outline"
			className="max-md:min-h-11"
			aria-label={label}
			onClick={async () => {
				try {
					await navigator.clipboard.writeText(text);
					setDone(true);
					clearTimeout(timer.current);
					timer.current = setTimeout(() => setDone(false), 1500);
				} catch {
					toast.error("Couldn't copy — select the text and copy it by hand.");
				}
			}}
		>
			{done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
			{done ? "Copied" : "Copy"}
		</Button>
	);
}

function CodeBlock({ code, copyLabel }: { code: string; copyLabel: string }) {
	return (
		<div className="flex flex-col gap-1.5">
			<pre className="whitespace-pre-wrap break-all rounded-md border border-border bg-background px-2 py-1.5 font-mono text-xs">
				{code}
			</pre>
			<div>
				<CopyButton text={code} label={copyLabel} />
			</div>
		</div>
	);
}

/** What to run or paste, for the client picked. With no `token` it shows a placeholder to replace. */
function ClientSetup({ token }: { token: string | null }) {
	const [client, setClient] = useState<McpClient>("claude-code");
	const setup = mcpSetup(client, window.location.origin, token);
	return (
		<div className="flex flex-col gap-3">
			<TabBar tabs={MCP_CLIENTS} active={client} onSelect={setClient} />
			<p className="text-muted-foreground text-sm">{setup.where}</p>
			<CodeBlock code={setup.code} copyLabel="Copy setup" />
		</div>
	);
}

function Connect() {
	return (
		<Section title="Connect">
			<p className="max-w-lg text-muted-foreground text-sm">
				This app has an MCP server, so AI tools can answer questions about your
				money and update your plan for you. It works with any client that can
				send a token in a header. Claude and ChatGPT on the web or phone can't
				yet, because they need a sign-in this app doesn't offer.
			</p>
			<ol className="flex list-decimal flex-col gap-5 pl-5 text-sm marker:text-muted-foreground">
				<li>
					<a
						href="#mcp-tokens"
						className="underline underline-offset-4 hover:text-foreground"
					>
						Create a token
					</a>{" "}
					below. The setup shown with it already has the token filled in.
				</li>
				<li>
					<div className="flex min-w-0 flex-col gap-3">
						<span>Add the server to your tool.</span>
						<ClientSetup token={null} />
					</div>
				</li>
				<li>
					Start a new session and ask something like “What's my net worth?”
				</li>
			</ol>
			<div className="flex flex-col gap-1.5">
				<span className="text-muted-foreground text-xs uppercase tracking-wider md:text-[0.65rem]">
					Server address
				</span>
				<CodeBlock
					code={mcpUrl(window.location.origin)}
					copyLabel="Copy server address"
				/>
				<p className="text-muted-foreground text-xs">
					The machine your tool runs on must be able to open this address.
				</p>
			</div>
		</Section>
	);
}

function Tokens() {
	const qc = useQueryClient();
	const list = useQuery(orpc.tokens.list.queryOptions());
	const isAdmin = useIsAdmin();

	const [name, setName] = useState("");
	const [scope, setScope] = useState<Scope>("read");
	const [expires, setExpires] = useState<string | null>("");
	/** Plaintext of the token just made. Lives only in this component's state: it is never fetched again. */
	const [fresh, setFresh] = useState<string | null>(null);

	const create = useMutation({
		...orpc.tokens.create.mutationOptions(),
		onSuccess: (r) => {
			setFresh(r.token);
			setName("");
			setExpires("");
			qc.invalidateQueries({ queryKey: orpc.tokens.key() });
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const revoke = useMutation({
		...orpc.tokens.revoke.mutationOptions(),
		onSuccess: (r) => {
			if (r.ok) toast.success("Token revoked.");
			else toast.error("That token was not found or is already revoked.");
			qc.invalidateQueries({ queryKey: orpc.tokens.key() });
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const canCreate =
		name.trim().length > 0 && expires != null && !create.isPending;

	return (
		<div id="mcp-tokens" className="scroll-mt-4">
			<Section title="Tokens">
				<div className="flex max-w-lg flex-col gap-2 text-muted-foreground text-sm">
					<p>
						A token lets one tool in through the MCP server, and works nowhere
						else. With write access the tool can change anything you can change
						in the app. Only changes to holdings and recurring expenses can be
						undone. Make one per tool, and revoke it when you stop using it.
					</p>
					{isAdmin && (
						<p>
							You're an admin, so a write token can also change the currencies
							and exchange rates that every user of this install shares.
						</p>
					)}
				</div>

				<form
					className={`flex flex-col gap-3 ${PHONE_FORM}`}
					onSubmit={(e) => {
						e.preventDefault();
						if (!canCreate) return;
						create.mutate({
							name: name.trim(),
							scope,
							// Valid through the end of the chosen day, in the owner's timezone.
							expiresAt: expires ? new Date(`${expires}T23:59:59`) : undefined,
						});
					}}
				>
					<div className="flex flex-wrap items-end gap-3">
						<Field label="Name">
							<TextInput
								value={name}
								onChange={(e) => setName(e.target.value)}
								placeholder="Claude Code on laptop"
								maxLength={80}
								enterKeyHint="done"
								className="w-full sm:w-56"
							/>
						</Field>
						<Field label="Expires (optional)">
							<DateInput
								value={expires}
								onChange={setExpires}
								min={todayISODate()}
								className="w-40 max-md:w-full"
								inputClassName="h-auto rounded-md border-border bg-background py-1.5 text-sm md:text-sm max-md:h-11 max-md:rounded-lg max-md:text-base"
							/>
						</Field>
					</div>
					<fieldset className="flex flex-wrap gap-x-5 gap-y-2 max-md:flex-col max-md:gap-0">
						<legend className="sr-only">Access</legend>
						{(Object.keys(SCOPE_LABEL) as Scope[]).map((s) => (
							<label
								key={s}
								className="flex items-center gap-2 text-sm max-md:min-h-11 max-md:gap-3 max-md:text-base"
							>
								<input
									type="radio"
									name="token-scope"
									checked={scope === s}
									onChange={() => setScope(s)}
									className="max-md:size-5"
								/>
								{SCOPE_LABEL[s]}
							</label>
						))}
					</fieldset>
					<div>
						<Button
							type="submit"
							size="sm"
							className="max-md:min-h-11 max-md:w-full"
							disabled={!canCreate}
						>
							{create.isPending ? "Creating…" : "Create token"}
						</Button>
					</div>
				</form>

				{fresh && (
					<div className="flex flex-col gap-3 rounded-xl border border-border bg-secondary/40 p-4">
						<p className="font-medium text-sm">
							You won't see this token again.
						</p>
						<div className="flex flex-col gap-1.5">
							<span className="text-muted-foreground text-xs uppercase tracking-wider md:text-[0.65rem]">
								Token
							</span>
							<code className="break-all rounded-md border border-border bg-background px-2 py-1.5 text-xs">
								{fresh}
							</code>
							<div>
								<CopyButton text={fresh} label="Copy token" />
							</div>
						</div>
						<div className="flex flex-col gap-1.5">
							<span className="text-muted-foreground text-xs uppercase tracking-wider md:text-[0.65rem]">
								Connect your tool
							</span>
							<ClientSetup token={fresh} />
						</div>
						<div>
							<Button
								type="button"
								size="sm"
								variant="ghost"
								className="max-md:min-h-11"
								onClick={() => {
									setFresh(null);
									// The mutation keeps its result too; drop it so the token is gone from memory.
									create.reset();
								}}
							>
								I've saved it
							</Button>
						</div>
					</div>
				)}

				{list.data && list.data.length === 0 && (
					<p className="text-muted-foreground text-sm">No tokens yet.</p>
				)}
				{list.data && list.data.length > 0 && (
					<ul className="flex flex-col divide-y divide-border rounded-xl border border-border max-md:overflow-hidden max-md:rounded-2xl max-md:bg-card">
						{list.data.map((t) => {
							const revoked = t.revokedAt != null;
							const expiresMs = asMs(t.expiresAt);
							const expired = expiresMs != null && expiresMs < Date.now();
							return (
								<li
									key={t.id}
									className={`flex items-start justify-between gap-3 px-4 py-3 ${revoked ? "opacity-50" : ""}`}
								>
									<div className="flex min-w-0 flex-col gap-0.5">
										<div className="flex flex-wrap items-center gap-x-2">
											<span className="break-words font-medium text-sm">
												{t.name}
											</span>
											<span className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground text-xs">
												{SCOPE_LABEL[t.scope]}
											</span>
											{revoked && (
												<span className="text-[var(--uncovered)] text-xs">
													revoked
												</span>
											)}
											{!revoked && expired && (
												<span className="text-[var(--uncovered)] text-xs">
													expired
												</span>
											)}
										</div>
										<span className="tnum break-all text-muted-foreground text-xs">
											{t.prefix}…
										</span>
										<span className="text-muted-foreground text-xs">
											Created {formatRelativeTime(asMs(t.createdAt))} · Last
											used{" "}
											{t.lastUsedAt
												? formatRelativeTime(asMs(t.lastUsedAt))
												: "never"}
											{expiresMs != null && !revoked && !expired
												? ` · Expires ${formatDate(expiresMs)}`
												: ""}
										</span>
									</div>
									{!revoked && (
										<ArmedDelete
											size="sm"
											label="Revoke"
											title="Revoke token"
											disabled={revoke.isPending}
											onConfirm={() => revoke.mutate({ id: t.id })}
											className="shrink-0 max-md:min-h-11"
										/>
									)}
								</li>
							);
						})}
					</ul>
				)}
			</Section>
		</div>
	);
}

const PROCEDURE_WORDS: Record<string, string> = {
	"plan.addInvestment": "Added a holding",
	"plan.updateInvestment": "Edited a holding",
	"plan.deleteInvestment": "Deleted a holding",
	"plan.addRecurring": "Added a recurring expense",
	"plan.updateRecurring": "Edited a recurring expense",
	"plan.deleteRecurring": "Deleted a recurring expense",
	"people.add": "Added a person",
	"people.update": "Edited a person",
	"people.remove": "Removed a person",
	"changes.undo": "Undid a change",
	"networth.logToday": "Logged today's net worth",
	"networth.add": "Added a net-worth entry",
	"networth.remove": "Removed a net-worth entry",
	"categories.create": "Added a category",
	"categories.update": "Edited a category",
	"categories.remove": "Removed a category",
	"categories.reorder": "Reordered categories",
	"rules.create": "Added a rule",
	"rules.update": "Edited a rule",
	"rules.remove": "Removed a rule",
	"rules.reorder": "Reordered rules",
	"overrides.set": "Recategorised a transaction",
	"overrides.clear": "Cleared a recategorisation",
	"splits.set": "Split a transaction",
	"splits.clear": "Cleared a split",
	"tax.setKpiConfig": "Changed the after-tax KPI",
	"tax.upsert": "Saved a tax profile",
	"tax.finalize": "Finalised a tax year",
	"currency.setDisplay": "Changed the display currency",
};

const procedureInWords = (path: string) => PROCEDURE_WORDS[path] ?? path;

const FIELD_LABEL: Record<string, string> = {
	name: "Name",
	type: "Type",
	platform: "Platform",
	group: "Group",
	principal: "Principal",
	annual_rate: "Rate",
	current_value: "Current value",
	expected_monthly_interest: "Monthly interest",
	interest_cadence: "Interest cadence",
	payout: "Payout",
	start_date: "Start",
	maturity_date: "Maturity",
	end_date: "End",
	action_on_maturity: "On maturity",
	status: "Status",
	active: "Active",
	is_passive_income_source: "Passive income",
	currency: "Currency",
	notes: "Notes",
	category: "Category",
	amount: "Amount",
	cadence: "Cadence",
	owner_id: "In whose name",
	tax_free: "Tax-free",
	counts_in_plan: "Counts in my plan",
};

const MONEY_FIELDS = new Set([
	"principal",
	"current_value",
	"expected_monthly_interest",
	"amount",
]);
const BOOLEAN_FIELDS = new Set([
	"active",
	"is_passive_income_source",
	"tax_free",
	"counts_in_plan",
]);
const SKIPPED_FIELDS = new Set(["updated_at", "created_at"]);

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const labelOf = (key: string) =>
	FIELD_LABEL[key] ??
	key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

function ChangedFields({ before, after }: { before: unknown; after: unknown }) {
	const m = useMoney();
	const b = isRow(before) ? before : {};
	const a = isRow(after) ? after : {};
	const currency = String(a.currency ?? b.currency ?? "INR");

	const { nameOf } = usePeople();
	const show = (key: string, v: unknown): string => {
		if (key === "owner_id")
			return v == null ? "Me" : (nameOf(String(v)) ?? "…");
		if (v == null || v === "") return "—";
		if (key === "annual_rate" && typeof v === "number") return formatRate(v);
		if (MONEY_FIELDS.has(key) && typeof v === "number")
			return m.fmtNative(v, currency);
		if (typeof v === "boolean") return v ? "yes" : "no";
		// SQLite stores booleans as 0/1 and the raw rows are shown as stored.
		if (BOOLEAN_FIELDS.has(key)) return v ? "yes" : "no";
		if (typeof v === "object") return JSON.stringify(v);
		const s = String(v);
		return s.length > 60 ? `${s.slice(0, 57)}…` : s;
	};

	const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter(
		(k) => !SKIPPED_FIELDS.has(k) && k !== "id",
	);
	// An update lists only what moved; an add or a delete has nothing to compare, so it names the row.
	const both = isRow(before) && isRow(after);
	const lines = both
		? keys
				.filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]))
				.map((k) => `${labelOf(k)}: ${show(k, b[k])} → ${show(k, a[k])}`)
		: [];
	const named = String((isRow(after) ? after : b).name ?? "");

	if (!both) {
		return named ? (
			<span className="break-words text-muted-foreground text-xs">{named}</span>
		) : null;
	}
	return (
		<ul className="flex flex-col gap-0.5 text-muted-foreground text-xs">
			{named && <li className="break-words font-medium">{named}</li>}
			{lines.map((l) => (
				<li key={l} className="tnum break-words">
					{l}
				</li>
			))}
		</ul>
	);
}

function RecentChanges() {
	const qc = useQueryClient();
	const q = useQuery(orpc.changes.list.queryOptions({ input: { limit: 50 } }));

	const undo = useMutation({
		...orpc.changes.undo.mutationOptions(),
		onSuccess: () => toast.success("Change undone."),
		// A refused undo (edited since, already undone) is an error carrying the reason.
		onError: (e: Error) => toast.error(e.message),
		// Undo only ever writes a holding or a recurring expense (see change-log.ts), so it refreshes the
		// change list and what reads those: the plan, the wealth figures, net worth, reconcile and spending.
		onSettled: () => {
			for (const queryKey of [
				orpc.changes.key(),
				orpc.plan.key(),
				orpc.networth.key(),
				orpc.reconcile.key(),
				orpc.spending.key(),
			]) {
				qc.invalidateQueries({ queryKey });
			}
		},
	});

	return (
		<Section title="Recent changes">
			<p className="max-w-lg text-muted-foreground text-sm">
				The last 50 writes to your data, from the app and over MCP. Edits to
				holdings and recurring expenses can be undone.
			</p>
			{q.data && q.data.length === 0 && (
				<p className="text-muted-foreground text-sm">Nothing changed yet.</p>
			)}
			{q.data && q.data.length > 0 && (
				<ul className="flex flex-col divide-y divide-border rounded-xl border border-border max-md:overflow-hidden max-md:rounded-2xl max-md:bg-card">
					{q.data.map((c) => {
						const undone = c.undoneAt != null;
						const undoable = c.entity != null && !undone;
						return (
							<li
								key={c.id}
								className="flex items-start justify-between gap-3 px-4 py-3"
							>
								<div
									className={`flex min-w-0 flex-col gap-0.5 ${undone ? "opacity-50" : ""}`}
								>
									<span className="font-medium text-sm">
										{procedureInWords(c.procedure)}
										{undone && (
											<span className="ml-2 font-normal text-muted-foreground text-xs">
												undone
											</span>
										)}
									</span>
									<span
										className="text-muted-foreground text-xs"
										title={formatDateTime(c.at)}
									>
										{formatRelativeTime(asMs(c.at))} ·{" "}
										{c.source === "mcp"
											? `MCP · ${c.tokenName ?? "token"}`
											: "App"}
									</span>
									{c.entity && (
										<ChangedFields before={c.before} after={c.after} />
									)}
								</div>
								{undoable && (
									<Button
										type="button"
										size="sm"
										variant="outline"
										className="shrink-0 max-md:min-h-11"
										disabled={undo.isPending}
										onClick={() => undo.mutate({ id: c.id })}
									>
										Undo
									</Button>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</Section>
	);
}
