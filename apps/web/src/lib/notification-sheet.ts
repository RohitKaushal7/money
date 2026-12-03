import { useSyncExternalStore } from "react";

/**
 * Open state of the reminders sheet, shared by every bell.
 *
 * The desktop rail and the phone top bar are both mounted at every width, so two bells exist at once; the
 * sheet itself is mounted once (see NotificationSheet) and any bell, or a `?notifications=1` link, flips
 * this.
 */
let open = false;
const listeners = new Set<() => void>();

export function setNotificationSheetOpen(next: boolean): void {
	if (open === next) return;
	open = next;
	for (const fn of listeners) fn();
}

export function useNotificationSheetOpen(): boolean {
	return useSyncExternalStore(
		(cb) => {
			listeners.add(cb);
			return () => {
				listeners.delete(cb);
			};
		},
		() => open,
		() => false,
	);
}
