import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	CalendarClock,
	CalendarX,
	FileUp,
	Landmark,
	type LucideIcon,
	TrendingUp,
} from "lucide-react";
import { maskDigits } from "@/lib/format";
import { haptics } from "@/lib/haptics";
import { setNotificationSheetOpen } from "@/lib/notification-sheet";
import { usePreference } from "@/lib/preferences";
import { relativeDay } from "@/lib/relative-day";
import { orpc } from "@/utils/orpc";
import { useReminders } from "./bell";

const KIND_ICON: Record<string, LucideIcon> = {
	subscription_due: CalendarClock,
	subscription_ending: CalendarX,
	holding_maturing: Landmark,
	holding_value_stale: TrendingUp,
	statement_import_due: FileUp,
};

/** `/plan?tab=x` -> { to: "/plan", search: { tab: "x" } } for the router. */
function parseUrl(url: string) {
	const u = new URL(url, "http://local");
	return {
		to: u.pathname,
		search: Object.fromEntries(u.searchParams.entries()),
	};
}

export function NotificationList({ onClose }: { onClose?: () => void }) {
	const { data, isLoading } = useReminders();
	const [hidden] = usePreference("privacy.hidden");
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const dismiss = useMutation(
		orpc.notifications.dismiss.mutationOptions({
			onSuccess: () =>
				queryClient.invalidateQueries({
					queryKey: orpc.notifications.list.key(),
				}),
		}),
	);
	const close = onClose ?? (() => setNotificationSheetOpen(false));

	if (isLoading || !data) {
		return <p className="py-6 text-muted-foreground text-sm">Loading…</p>;
	}
	return (
		<div className="flex flex-col gap-1">
			{!data.enabled && (
				<Link
					to="/settings"
					search={{ tab: "notifications" } as never}
					onClick={close}
					className="pressable rounded-xl bg-secondary/60 px-3 py-3 text-muted-foreground text-sm"
				>
					Reminders are off — turn them on in Settings
				</Link>
			)}
			{data.items.length === 0 ? (
				<p className="py-6 text-center text-muted-foreground text-sm">
					Nothing needs you right now.
				</p>
			) : (
				<ul className="flex flex-col">
					{data.items.map((r) => {
						const Icon = KIND_ICON[r.kind] ?? CalendarClock;
						const amount = r.amountLabel
							? hidden
								? maskDigits(r.amountLabel)
								: r.amountLabel
							: null;
						const sub = [amount, r.detail].filter(Boolean).join(" · ");
						return (
							<li
								key={r.key}
								className="flex items-center gap-1 border-border border-b last:border-b-0"
							>
								<button
									type="button"
									onClick={() => {
										haptics.selected();
										close();
										navigate(parseUrl(r.url) as never);
									}}
									className="pressable flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 text-left"
								>
									<span className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground">
										<Icon className="size-4" />
										{r.isNew && (
											<span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-card bg-primary">
												<span className="sr-only">New</span>
											</span>
										)}
									</span>
									<span className="min-w-0 flex-1">
										<span className="block truncate font-medium text-sm">
											{r.title}
										</span>
										{sub && (
											<span className="tnum block truncate text-muted-foreground text-xs">
												{sub}
											</span>
										)}
										{r.lifecycle === "fix" && (
											<span className="block text-muted-foreground/70 text-xs">
												Clears when you update it
											</span>
										)}
									</span>
									{r.dueDate && (
										<span className="shrink-0 text-muted-foreground text-xs">
											{relativeDay(r.dueDate)}
										</span>
									)}
								</button>
								{r.lifecycle === "date" && (
									<button
										type="button"
										disabled={dismiss.isPending}
										onClick={() => dismiss.mutate({ key: r.key })}
										className="pressable touch:h-11 shrink-0 rounded-full px-3 text-muted-foreground text-xs hover:bg-secondary"
									>
										Dismiss
									</button>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
