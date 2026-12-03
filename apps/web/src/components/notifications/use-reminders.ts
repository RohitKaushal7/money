import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/utils/orpc";

const FIVE_MINUTES = 5 * 60_000;

/** Reminders, from `notifications.list`. Shared by the bell badge and the sheet; React Query dedupes. */
export function useReminders() {
	return useQuery({
		...orpc.notifications.list.queryOptions(),
		refetchInterval: FIVE_MINUTES,
	});
}
