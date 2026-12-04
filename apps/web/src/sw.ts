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
import { uniquePrecacheEntries } from "./lib/precache";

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
precacheAndRoute(uniquePrecacheEntries(self.__WB_MANIFEST));
registerRoute(
	new NavigationRoute(createHandlerBoundToURL("index.html"), {
		denylist: [/^\/rpc/, /^\/api/, /^\/mcp/, /^\/healthz/, /^\/\.well-known\//],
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

const FALLBACK_PUSH: PushPayload = {
	title: "money",
	body: "You have a new reminder",
	url: "/",
	tag: "money",
};

// Always shows something: a push that shows no notification can get the permission revoked.
function readPayload(event: PushEvent): PushPayload {
	let raw: Partial<Record<keyof PushPayload, unknown>> = {};
	try {
		const data = event.data?.json();
		if (data && typeof data === "object") raw = data;
	} catch {
		// malformed or empty: use the fallback
	}
	const pick = (k: keyof PushPayload) =>
		typeof raw[k] === "string" && raw[k]
			? (raw[k] as string)
			: FALLBACK_PUSH[k];
	return {
		title: pick("title"),
		body: pick("body"),
		url: pick("url"),
		tag: pick("tag"),
	};
}

self.addEventListener("push", (event) => {
	const payload = readPayload(event);
	event.waitUntil(
		self.registration.showNotification(payload.title, {
			body: payload.body,
			tag: payload.tag,
			data: { url: payload.url },
			icon: "/pwa-192x192.png",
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
			const existing = windows.find(
				(c) => new URL(c.url).origin === self.location.origin,
			);
			if (existing) {
				try {
					await existing.focus();
					// Tell the open app to route in place: navigate() would reload it, costing the PIN
					// re-entry and any unsaved state. The app ignores anything that isn't a same-origin path.
					existing.postMessage({
						type: "navigate",
						url: target.slice(self.location.origin.length) || "/",
					});
					return;
				} catch {
					// fall through to openWindow
				}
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
