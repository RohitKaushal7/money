import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "@money/env/server";
import webpush from "web-push";
import { dataDir } from "../paths";

export interface VapidKeys {
	publicKey: string;
	privateKey: string;
	subject: string;
}

let cached: VapidKeys | null | undefined;

/** Test-only: forget the in-module cache so the next call re-reads env / the key file. */
export function resetVapidCacheForTests(): void {
	cached = undefined;
}

function subject(): string {
	if (env.VAPID_SUBJECT) return env.VAPID_SUBJECT;
	if (env.BETTER_AUTH_URL?.startsWith("https:")) return env.BETTER_AUTH_URL;
	return "mailto:admin@localhost";
}

/**
 * VAPID keys: env if both set; else `${dataDir()}/vapid.json`; else generated there (mode 600).
 * Null only when generation / IO fails, so push degrades instead of taking the API down.
 */
export function vapidKeys(): VapidKeys | null {
	if (cached) return cached;
	try {
		if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
			cached = {
				publicKey: env.VAPID_PUBLIC_KEY,
				privateKey: env.VAPID_PRIVATE_KEY,
				subject: subject(),
			};
			return cached;
		}
		const file = join(dataDir(), "vapid.json");
		let pair: { publicKey?: string; privateKey?: string } = {};
		if (existsSync(file)) pair = JSON.parse(readFileSync(file, "utf8"));
		if (!pair.publicKey || !pair.privateKey) {
			pair = webpush.generateVAPIDKeys();
			writeFileSync(file, JSON.stringify(pair), { mode: 0o600 });
			chmodSync(file, 0o600);
		}
		cached = {
			publicKey: pair.publicKey as string,
			privateKey: pair.privateKey as string,
			subject: subject(),
		};
		return cached;
	} catch (e) {
		console.error("[push] VAPID keys unavailable", e);
		return null;
	}
}
