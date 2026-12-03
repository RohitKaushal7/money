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

export async function currentSubscription(): Promise<PushSubscription | null> {
	if (!("serviceWorker" in navigator)) return null;
	const reg = await navigator.serviceWorker.ready;
	return reg.pushManager.getSubscription();
}

/** Ask permission and subscribe this device. Throws if permission is refused. */
export async function enablePushOnThisDevice(
	vapidKey: string,
): Promise<PushSubscriptionJSON> {
	const permission = await Notification.requestPermission();
	if (permission !== "granted")
		throw new Error("Notification permission denied");
	const reg = await navigator.serviceWorker.ready;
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
