import { pushSubscriptions } from "@money/db";
import { eq } from "drizzle-orm";
import webpush from "web-push";
import { appDbFor } from "../db";
import { vapidKeys } from "./vapid";

export interface PushPayload {
	title: string;
	body: string;
	url: string;
	tag: string;
}

export type SendResult =
	| { ok: true }
	| { ok: false; status?: number; error: string };

export type Sender = (
	sub: { endpoint: string; p256dh: string; auth: string },
	payload: PushPayload,
) => Promise<SendResult>;

export const webPushSender: Sender = async (sub, payload) => {
	const keys = vapidKeys();
	if (!keys) return { ok: false, error: "push unavailable" };
	try {
		await webpush.sendNotification(
			{ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
			JSON.stringify(payload),
			{
				TTL: 86400,
				urgency: "normal",
				vapidDetails: {
					subject: keys.subject,
					publicKey: keys.publicKey,
					privateKey: keys.privateKey,
				},
			},
		);
		return { ok: true };
	} catch (e) {
		const status = (e as { statusCode?: number }).statusCode;
		return {
			ok: false,
			status,
			error: e instanceof Error ? e.message : String(e),
		};
	}
};

/** Push to every device of a user. Never throws for per-device failures. */
export async function sendToUser(
	uid: string,
	payload: PushPayload,
	send: Sender = webPushSender,
): Promise<{ delivered: number; failed: number }> {
	const db = appDbFor(uid);
	const subs = await db.select().from(pushSubscriptions);
	const results = await Promise.all(
		subs.map(async (s) => {
			let r: SendResult;
			try {
				r = await send(
					{ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth },
					payload,
				);
			} catch (e) {
				r = { ok: false, error: e instanceof Error ? e.message : String(e) };
			}
			try {
				const where = eq(pushSubscriptions.endpoint, s.endpoint);
				if (r.ok) {
					await db
						.update(pushSubscriptions)
						.set({ lastSuccessAt: new Date(), lastError: null })
						.where(where);
				} else if (r.status === 404 || r.status === 410) {
					await db.delete(pushSubscriptions).where(where);
				} else {
					await db
						.update(pushSubscriptions)
						.set({ lastError: r.error })
						.where(where);
				}
			} catch (e) {
				// the push already went out; a bookkeeping failure must not un-count it
				console.error("[notifications] push bookkeeping failed", e);
			}
			return r.ok;
		}),
	);
	const delivered = results.filter(Boolean).length;
	return { delivered, failed: results.length - delivered };
}
