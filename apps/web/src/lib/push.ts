/** Browser-side Web Push helpers: feature detection, subscribing this device, labelling it. */

export type PushSupport =
	| "supported"
	| "unsupported"
	| "ios-not-installed"
	| "denied";

/** What this browser can do about push. iOS only allows it from an installed home-screen app. */
export function pushSupport(): PushSupport {
	if (typeof window === "undefined" || typeof navigator === "undefined") {
		return "unsupported";
	}
	const ua = navigator.userAgent;
	const isIOS =
		/iPhone|iPad|iPod/.test(ua) ||
		(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
	const standalone =
		window.matchMedia?.("(display-mode: standalone)").matches === true ||
		(navigator as Navigator & { standalone?: boolean }).standalone === true;
	if (isIOS && !standalone) return "ios-not-installed";
	if (
		!("serviceWorker" in navigator) ||
		!("PushManager" in window) ||
		!("Notification" in window)
	) {
		return "unsupported";
	}
	if (Notification.permission === "denied") return "denied";
	return "supported";
}

/** VAPID public keys arrive url-safe base64; `subscribe` wants the raw bytes. */
export function urlBase64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
	const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
	const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
	const out = new Uint8Array(new ArrayBuffer(raw.length));
	for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
	return out;
}

/** `serviceWorker.ready` never settles when no worker is registered, so give up after a while. */
export async function readyRegistration(
	timeoutMs = 5000,
): Promise<ServiceWorkerRegistration | null> {
	if (typeof navigator === "undefined" || !("serviceWorker" in navigator))
		return null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), timeoutMs);
	});
	try {
		return await Promise.race([navigator.serviceWorker.ready, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

export async function currentSubscription(
	timeoutMs?: number,
): Promise<PushSubscription | null> {
	const reg = await readyRegistration(timeoutMs);
	return reg ? reg.pushManager.getSubscription() : null;
}

/** Ask permission and subscribe this device. Throws if permission is refused. */
export async function enablePushOnThisDevice(
	vapidKey: string,
): Promise<PushSubscriptionJSON> {
	const permission = await Notification.requestPermission();
	if (permission !== "granted")
		throw new Error("Notification permission denied");
	const reg = await readyRegistration();
	if (!reg)
		throw new Error("No service worker is running, so push is unavailable");
	const sub =
		(await reg.pushManager.getSubscription()) ??
		(await reg.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: urlBase64ToUint8Array(vapidKey),
		}));
	return sub.toJSON();
}

/** A short human name for a device, from its user agent. */
export function deviceLabel(ua: string): string {
	if (/iPhone|iPad|iPod/.test(ua)) return "iPhone";
	if (/Android/.test(ua)) return "Android";
	if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
	if (/Windows/.test(ua)) return "Windows";
	if (/Linux|X11/.test(ua)) return "Linux";
	return "Browser";
}

/**
 * Detach this browser from push before signing out, so the next person on it (or nobody) doesn't keep
 * receiving the signed-out user's reminders. Strictly best-effort: every step swallows its own failure
 * (a locked session, no network, no service worker) and the whole thing is time-boxed, so it can never
 * block or break the sign-out that follows.
 */
export async function forgetThisDevicePush(
	unsubscribeOnServer: (endpoint: string) => Promise<unknown>,
	getSubscription: () => Promise<{
		endpoint: string;
		unsubscribe: () => Promise<unknown>;
	} | null> = () => currentSubscription(1500),
	timeoutMs = 4000,
): Promise<void> {
	const work = (async () => {
		const sub = await getSubscription().catch(() => null);
		if (!sub) return;
		await unsubscribeOnServer(sub.endpoint).catch(() => {});
		await sub.unsubscribe().catch(() => {});
	})();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, timeoutMs);
	});
	try {
		await Promise.race([work, limit]);
	} finally {
		clearTimeout(timer);
	}
}

/** `forgetThisDevicePush` wired to the real server client. */
export async function forgetThisDevicePushOnServer(): Promise<void> {
	const { client } = await import("@/utils/orpc");
	await forgetThisDevicePush((endpoint) =>
		client.notifications.unsubscribe({ endpoint }),
	);
}
