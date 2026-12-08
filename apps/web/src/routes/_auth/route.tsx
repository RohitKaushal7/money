import { createFileRoute, Outlet, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { LockGate, useLockHotkey } from "@/components/lock-screen";
import { NotificationSheet } from "@/components/notifications/bell";
import { PhoneTopBar, TabBarNav } from "@/components/phone-nav";
import { usePrivacyHotkey } from "@/components/privacy-toggle";
import { Sidebar } from "@/components/sidebar";
import { requireSession } from "@/lib/session";
import { navigateTarget } from "@/lib/sw-navigate";
import { useLayoutGuard } from "@/lib/use-layout";

export const Route = createFileRoute("/_auth")({
	component: AuthLayout,
	beforeLoad: async ({ context }) => ({
		session: await requireSession(context.queryClient),
	}),
});

/**
 * The app shell. Desktop: rail | page. Phone: top bar / page / tab bar, stacked in one screen-tall column,
 * with only the page scrolling (each page's own `<main>`), so the bars never move and never cover content.
 */
function AuthLayout() {
	const router = useRouter();
	// A tapped notification asks the already-open app to route in place (the service worker can't
	// navigate it without a reload, which would drop the unlocked state).
	useEffect(() => {
		if (!("serviceWorker" in navigator)) return;
		const onMessage = (e: MessageEvent) => {
			const url = navigateTarget(e.data);
			if (url) router.history.push(url);
		};
		navigator.serviceWorker.addEventListener("message", onMessage);
		return () =>
			navigator.serviceWorker.removeEventListener("message", onMessage);
	}, [router]);
	usePrivacyHotkey();
	useLockHotkey();
	useLayoutGuard();
	return (
		<LockGate>
			<div className="flex h-dvh">
				<Sidebar />
				<NotificationSheet />
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					<PhoneTopBar />
					{/* named so a page change animates only the page, never the bars around it (index.css) */}
					<div
						data-page-pane
						className="min-h-0 flex-1 [view-transition-name:page]"
					>
						<Outlet />
					</div>
					<TabBarNav />
				</div>
			</div>
		</LockGate>
	);
}
