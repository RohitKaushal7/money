import { Button } from "@money/ui/components/button";
import { Sheet } from "@money/ui/components/sheet";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { useEffect } from "react";
import {
	setNotificationSheetOpen,
	useNotificationSheetOpen,
} from "@/lib/notification-sheet";
import { orpc } from "@/utils/orpc";
import { NotificationList } from "./list";

const FIVE_MINUTES = 5 * 60_000;

/** Reminders, from `notifications.list`. Shared by the bell badge and the sheet; React Query dedupes. */
export function useReminders() {
	return useQuery({
		...orpc.notifications.list.queryOptions(),
		refetchInterval: FIVE_MINUTES,
	});
}

/**
 * The bell with an unseen-count badge. Opens the one shared {@link NotificationSheet}.
 * `bar`: the phone top bar's borderless round button; otherwise the rail's outline icon button.
 */
export function NotificationBell({ variant }: { variant?: "bar" } = {}) {
	const { data } = useReminders();
	const count = data?.newCount ?? 0;
	const label = count > 0 ? `Reminders, ${count} new` : "Reminders";
	return (
		<Button
			variant={variant === "bar" ? "ghost" : "outline"}
			size="icon"
			onClick={() => setNotificationSheetOpen(true)}
			title="Reminders"
			className={`relative ${variant === "bar" ? "rounded-full text-muted-foreground" : ""}`}
		>
			<Bell className="h-[1.2rem] w-[1.2rem]" />
			{count > 0 && (
				<span
					aria-hidden="true"
					className="tnum absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-medium text-[0.625rem] text-primary-foreground leading-none"
				>
					{count > 9 ? "9+" : count}
				</span>
			)}
			<span className="sr-only">{label}</span>
		</Button>
	);
}

/**
 * The single reminders sheet, mounted once by the authenticated layout. The shared Sheet is a bottom sheet that, from `md`, is held to a phone's width in the middle. Also opens when the URL carries
 * `?notifications=1` (the summary push's target) on any route, then strips the param.
 */
export function NotificationSheet() {
	const open = useNotificationSheetOpen();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const wantsOpen = useRouterState({
		select: (s) =>
			(s.location.search as Record<string, unknown>).notifications === 1 ||
			(s.location.search as Record<string, unknown>).notifications === "1",
	});
	const markSeen = useMutation(
		orpc.notifications.markSeen.mutationOptions({
			onSuccess: () =>
				queryClient.invalidateQueries({
					queryKey: orpc.notifications.list.key(),
				}),
		}),
	);

	useEffect(() => {
		if (!wantsOpen) return;
		setNotificationSheetOpen(true);
		navigate({
			to: ".",
			search: (prev: Record<string, unknown>) => {
				const { notifications: _drop, ...rest } = prev;
				return rest;
			},
			replace: true,
		});
	}, [wantsOpen, navigate]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: mark seen once per opening
	useEffect(() => {
		if (open) markSeen.mutate({});
	}, [open]);

	return (
		<Sheet
			open={open}
			onOpenChange={setNotificationSheetOpen}
			title="Reminders"
		>
			<NotificationList onClose={() => setNotificationSheetOpen(false)} />
		</Sheet>
	);
}
