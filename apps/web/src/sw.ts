/// <reference lib="webworker" />
import type { AppRouterClient } from "@money/api/routers/index";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { clientsClaim } from "workbox-core";
import {
	cleanupOutdatedCaches,
	createHandlerBoundToURL,
	precacheAndRoute,
} from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

declare const self: ServiceWorkerGlobalScope & {
	__WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
};

// `PushSubscriptionChangeEvent` isn't in the webworker lib yet.
type PushSubscriptionChangeEvent = ExtendableEvent & {
	oldSubscription: PushSubscription | null;
	newSubscription: PushSubscription | null;
};

type PushPayload = { title: string; body: string; url: string; tag: string };

// autoUpdate: a new worker takes over straight away.
self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);
registerRoute(
	new NavigationRoute(createHandlerBoundToURL("index.html"), {
		denylist: [/^\/rpc/, /^\/api/, /^\/mcp/, /^\/healthz/],
	}),
);

// Same URL rule as utils/orpc.ts: absolute (dev API on :3000) as-is, "/"-relative against this origin.
function serverUrl(): string {
	const raw = (import.meta.env.VITE_SERVER_URL as string | undefined) ?? "/";
	const normalized = raw.endsWith("/") ? raw.slice(0, -1) : raw;
	if (normalized !== "" && !normalized.startsWith("/")) return normalized;
	return `${self.location.origin}${normalized}`;
}

const client: AppRouterClient = createORPCClient(
	new RPCLink({
		url: `${serverUrl()}/rpc`,
		fetch: (req, init) => fetch(req, { ...init, credentials: "include" }),
	}),
);

self.addEventListener("push", (event) => {
	let payload: PushPayload;
	try {
		payload = event.data?.json() as PushPayload;
	} catch {
		return;
	}
	if (!payload?.title) return;
	event.waitUntil(
		self.registration.showNotification(payload.title, {
			body: payload.body,
			tag: payload.tag,
			data: { url: payload.url },
			icon: "/pwa-192x192.png",
			badge: "/pwa-64x64.png",
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const target = new URL(
		(event.notification.data as { url?: string } | null)?.url ?? "/",
		self.location.origin,
	).href;
	event.waitUntil(
		(async () => {
			const windows = await self.clients.matchAll({
				type: "window",
				includeUncontrolled: true,
			});
			const existing = windows.find((c) =>
				c.url.startsWith(self.location.origin),
			);
			if (existing) {
				await existing.focus();
				await existing.navigate(target);
				return;
			}
			await self.clients.openWindow(target);
		})(),
	);
});

self.addEventListener("pushsubscriptionchange", (rawEvent) => {
	const event = rawEvent as PushSubscriptionChangeEvent;
	event.waitUntil(
		(async () => {
			const oldSub = event.oldSubscription;
			if (!oldSub) return;
			const applicationServerKey =
				oldSub.options.applicationServerKey ??
				(await client.notifications.vapidPublicKey()).key;
			if (!applicationServerKey) return;
			const sub = await self.registration.pushManager.subscribe({
				userVisibleOnly: true,
				applicationServerKey,
			});
			const json = sub.toJSON();
			if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return;
			await client.notifications.resubscribe({
				oldEndpoint: oldSub.endpoint,
				subscription: {
					endpoint: json.endpoint,
					keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
				},
			});
		})().catch(() => {
			// Best effort: the next in-app open re-syncs the subscription.
		}),
	);
});
