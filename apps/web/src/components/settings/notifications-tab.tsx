import { Button } from "@money/ui/components/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	ListGroup,
	ROW_CLASS,
	RowChevron,
	RowText,
	SwitchRow,
} from "@/components/list-group";
import { Section } from "@/components/settings/section";
import { formatRelativeTime } from "@/lib/format";
import {
	currentSubscription,
	deviceLabel,
	enablePushOnThisDevice,
	type PushSupport,
	pushSupport,
} from "@/lib/push";
import { orpc } from "@/utils/orpc";

/** "1 day before", "30 days after", "0 days before". */
export function daysLabel(n: number, direction: "before" | "after"): string {
	return `${n === 1 ? "1 day" : `${n} days`} ${direction}`;
}

export function NotificationsTab() {
	return (
		<>
			<ThisDevice />
			<OtherDevices />
			<Reminders />
		</>
	);
}

/** Everything a notifications change can affect: prefs, devices, and the bell's list. */
function useInvalidate() {
	const qc = useQueryClient();
	return () => qc.invalidateQueries({ queryKey: orpc.notifications.key() });
}

const THIS_DEVICE_KEY = ["push", "this-device"] as const;

/** This browser's push endpoint (null when it has none). The one source for both device sections. */
function useThisDeviceEndpoint() {
	const qc = useQueryClient();
	const q = useQuery({
		queryKey: THIS_DEVICE_KEY,
		queryFn: async () => (await currentSubscription())?.endpoint ?? null,
		staleTime: Number.POSITIVE_INFINITY,
	});
	return {
		endpoint: q.data ?? null,
		loading: q.isLoading,
		refresh: () => qc.invalidateQueries({ queryKey: THIS_DEVICE_KEY }),
	};
}

function ThisDevice() {
	const invalidate = useInvalidate();
	const vapid = useQuery(orpc.notifications.vapidPublicKey.queryOptions());
	const devices = useQuery(orpc.notifications.devices.queryOptions());
	const [support, setSupport] = useState<PushSupport>(() => pushSupport());
	const {
		endpoint,
		loading,
		refresh: refreshEndpoint,
	} = useThisDeviceEndpoint();
	const [busy, setBusy] = useState(false);

	const refresh = async () => {
		setSupport(pushSupport());
		await refreshEndpoint();
	};

	const subscribe = useMutation(orpc.notifications.subscribe.mutationOptions());
	const unsubscribe = useMutation(
		orpc.notifications.unsubscribe.mutationOptions(),
	);
	const test = useMutation(orpc.notifications.test.mutationOptions());

	const key = vapid.data?.key ?? null;
	// This browser is only "on" if the server also knows its endpoint.
	const known = endpoint
		? (devices.data?.some((d) => d.endpoint === endpoint) ?? false)
		: false;
	const on = endpoint != null && known;

	const enable = async () => {
		if (!key) return;
		setBusy(true);
		try {
			const sub = await enablePushOnThisDevice(key);
			if (!sub.endpoint || !sub.keys?.p256dh || !sub.keys.auth)
				throw new Error("This browser returned an incomplete subscription.");
			await subscribe.mutateAsync({
				endpoint: sub.endpoint,
				keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
				label: deviceLabel(navigator.userAgent),
			});
			toast.success("Notifications are on for this device.");
			invalidate();
		} catch (e) {
			const denied =
				typeof Notification !== "undefined" &&
				Notification.permission === "denied";
			toast.error(
				denied
					? "Notifications are blocked. Allow them in your browser's site settings."
					: e instanceof Error && e.message.includes("permission")
						? "Permission wasn't granted, so notifications stay off."
						: `Couldn't turn notifications on: ${(e as Error).message}`,
			);
		} finally {
			await refresh();
			setBusy(false);
		}
	};

	const disable = async () => {
		setBusy(true);
		try {
			const sub = await currentSubscription().catch(() => null);
			// Prefer the browser's endpoint; fall back to the one the server lists for this device.
			const ep = sub?.endpoint ?? endpoint;
			if (!ep) {
				toast.info("Nothing to turn off on this device.");
				return;
			}
			try {
				await sub?.unsubscribe();
			} catch {
				// Still tell the server, or it keeps pushing to a device that stopped listening.
			}
			await unsubscribe.mutateAsync({ endpoint: ep });
			toast.success("Notifications are off for this device.");
			invalidate();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			await refresh();
			setBusy(false);
		}
	};

	const sendTest = async () => {
		try {
			const r = await test.mutateAsync(undefined);
			if (r.delivered > 0) {
				toast.success(
					`Sent to ${r.delivered} device${r.delivered === 1 ? "" : "s"}${r.failed ? `, ${r.failed} failed` : ""}.`,
				);
			} else {
				toast.error(
					r.failed
						? `Couldn't reach ${r.failed} device${r.failed === 1 ? "" : "s"}.`
						: "No devices to send to. Turn notifications on first.",
				);
			}
			invalidate();
		} catch (e) {
			toast.error((e as Error).message);
		}
	};

	let state: string;
	let hint: string | undefined;
	if (vapid.isLoading || devices.isLoading || loading) state = "Checking…";
	else if (key == null) state = "Push isn't available on this server";
	else if (support === "ios-not-installed") {
		state = "Not installed";
		hint =
			"On iPhone, add money to your Home Screen first (Share → Add to Home Screen).";
	} else if (support === "unsupported")
		state = "This browser can't receive notifications";
	else if (support === "denied") {
		state = "Blocked in browser settings";
		hint = "Allow notifications for this site, then come back.";
	} else if (on) state = "Notifications are on for this device";
	else state = "Off on this device";

	const canAct = key != null && support === "supported";

	return (
		<Section title="This device">
			<ListGroup>
				<div className="flex flex-col gap-3 px-4 py-3">
					<RowText label={state} hint={hint} />
					{canAct && (
						<div className="flex flex-wrap gap-2">
							{on ? (
								<>
									<Button
										variant="outline"
										className="max-md:min-h-11"
										disabled={busy}
										onClick={disable}
									>
										Disable
									</Button>
									<Button
										variant="outline"
										className="max-md:min-h-11"
										disabled={test.isPending}
										onClick={sendTest}
									>
										Send test
									</Button>
								</>
							) : (
								<Button
									className="max-md:min-h-11"
									disabled={busy}
									onClick={enable}
								>
									Enable
								</Button>
							)}
						</div>
					)}
				</div>
			</ListGroup>
		</Section>
	);
}

function OtherDevices() {
	const invalidate = useInvalidate();
	const devices = useQuery(orpc.notifications.devices.queryOptions());
	const { endpoint: mine, loading } = useThisDeviceEndpoint();
	const remove = useMutation({
		...orpc.notifications.unsubscribe.mutationOptions(),
		onSuccess: invalidate,
		onError: (e: Error) => toast.error(e.message),
	});
	const others = (devices.data ?? []).filter((d) => d.endpoint !== mine);
	if (loading || others.length === 0) return null;

	return (
		<Section title="Other devices">
			<ListGroup>
				{others.map((d) => (
					<div
						key={d.endpoint}
						className="flex min-h-14 items-center gap-3 px-4 py-2.5"
					>
						<RowText
							label={d.label ?? "Unnamed device"}
							hint={
								d.lastError
									? `Last push failed: ${d.lastError}`
									: d.lastSuccessAt
										? `Last reached ${formatRelativeTime(new Date(d.lastSuccessAt).getTime())}`
										: "Not reached yet"
							}
						/>
						<Button
							variant="outline"
							size="sm"
							className="max-md:min-h-11"
							disabled={remove.isPending}
							onClick={() => remove.mutate({ endpoint: d.endpoint })}
						>
							Remove
						</Button>
					</div>
				))}
			</ListGroup>
		</Section>
	);
}

function Reminders() {
	const invalidate = useInvalidate();
	const router = useRouter();
	const prefs = useQuery(orpc.notifications.prefs.queryOptions());
	const setEnabled = useMutation({
		...orpc.notifications.setEnabled.mutationOptions(),
		onSuccess: invalidate,
		onError: (e: Error) => toast.error(e.message),
	});
	const setPrefs = useMutation({
		...orpc.notifications.setPrefs.mutationOptions(),
		onSuccess: invalidate,
		onError: (e: Error) => toast.error(e.message),
	});
	const p = prefs.data;
	if (!p) return null;
	const kinds = Object.entries(p.kinds);
	// The tax dates are fixed by law, so theirs are switches and nothing more.
	const groups = [
		{ of: kinds.filter(([, k]) => k.defaultDays !== null) },
		{
			label: "Tax",
			footer: "These dates are fixed by law.",
			of: kinds.filter(([, k]) => k.defaultDays === null),
		},
	];

	return (
		<>
			<Section title="Reminders">
				<ListGroup footer="Off means nothing is pushed to any device. The bell still lists what needs you.">
					<SwitchRow
						on={p.enabled}
						onToggle={() => setEnabled.mutate({ enabled: !p.enabled })}
						label="Send reminders"
						hint="Push a notification each morning when something needs you"
						disabled={setEnabled.isPending}
					/>
				</ListGroup>
				{groups.map(({ label, footer, of }) => (
					<ListGroup key={label ?? "all"} label={label} footer={footer}>
						{of.map(([kind, k]) => (
							<div key={kind} className="flex flex-col">
								<SwitchRow
									on={k.enabled}
									onToggle={() =>
										setPrefs.mutate({
											kind: kind as never,
											enabled: !k.enabled,
										})
									}
									label={k.label}
									hint={k.explain}
									disabled={!p.enabled || setPrefs.isPending}
								/>
								{k.defaultDays !== null && (
									<DaysField
										disabled={!p.enabled || !k.enabled}
										value={k.days}
										defaultDays={k.defaultDays}
										direction={k.direction}
										onCommit={(days) =>
											setPrefs.mutateAsync({ kind: kind as never, days })
										}
									/>
								)}
							</div>
						))}
					</ListGroup>
				))}
			</Section>

			{p.unscheduled.length > 0 && (
				<Section title="Can't remind">
					<ListGroup
						label="Add a start date to get reminders"
						footer="These recurring expenses have no start date, so there's nothing to count from."
					>
						{p.unscheduled.map((u) => (
							<button
								key={u.id}
								type="button"
								className={ROW_CLASS}
								onClick={() => router.history.push(`/plan?expense=${u.id}`)}
							>
								<RowText label={u.name} />
								<RowChevron />
							</button>
						))}
					</ListGroup>
				</Section>
			)}
		</>
	);
}

/** "[ 7 ] days before" — committed on blur or Enter; empty means "use the default". */
function DaysField({
	value,
	defaultDays,
	direction,
	disabled,
	onCommit,
}: {
	value: number;
	defaultDays: number;
	direction: "before" | "after";
	disabled: boolean;
	onCommit: (days: number | null) => Promise<unknown>;
}) {
	const isDefault = value === defaultDays;
	// Shown empty when it's the default, so the placeholder reads as "default".
	const shown = isDefault ? "" : String(value);
	const [draft, setDraft] = useState(shown);
	useEffect(() => setDraft(shown), [shown]);

	const commit = async () => {
		const t = draft.trim();
		if (t === shown) return;
		let days: number | null = t === "" ? null : Number(t);
		if (days != null && (!Number.isInteger(days) || days < 0 || days > 365)) {
			toast.error("Enter a whole number from 0 to 365");
			setDraft(shown);
			return;
		}
		if (days === defaultDays) days = null; // the default is stored as "no override"
		if (days === null && isDefault) {
			setDraft("");
			return;
		}
		try {
			await onCommit(days);
		} catch {
			setDraft(shown); // the mutation's onError already toasted the server's message
		}
	};

	const n = draft.trim() === "" ? defaultDays : Number(draft);
	return (
		<label
			className={`flex items-center gap-3 border-border border-t px-4 pt-2 pb-3 text-muted-foreground text-sm ${disabled ? "opacity-50" : ""}`}
		>
			<input
				type="text"
				inputMode="numeric"
				enterKeyHint="done"
				aria-label="Days"
				disabled={disabled}
				value={draft}
				placeholder={String(defaultDays)}
				onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
				onBlur={commit}
				onKeyDown={(e) => {
					if (e.key === "Enter") e.currentTarget.blur();
				}}
				className="tnum h-11 w-20 rounded-lg border border-border bg-background px-3 text-base text-foreground disabled:cursor-not-allowed"
			/>
			<span>
				{Number.isFinite(n) ? daysLabel(n, direction) : `days ${direction}`}
			</span>
		</label>
	);
}
