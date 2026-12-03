import { afterEach, describe, expect, test } from "bun:test";
import {
	deviceLabel,
	forgetThisDevicePush,
	pushSupport,
	readyRegistration,
	urlBase64ToUint8Array,
} from "./push";

describe("urlBase64ToUint8Array", () => {
	test("decodes a url-safe base64 string without padding", () => {
		// "hello?>" -> aGVsbG8_Pg (url-safe: '_' for '/', no '=' padding)
		expect([...urlBase64ToUint8Array("aGVsbG8_Pg")]).toEqual([
			104, 101, 108, 108, 111, 63, 62,
		]);
	});
	test("maps - and _ to + and /", () => {
		expect([...urlBase64ToUint8Array("-_8")]).toEqual([251, 255]);
	});
});

describe("deviceLabel", () => {
	test("iPhone", () => {
		expect(
			deviceLabel(
				"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
			),
		).toBe("iPhone");
	});
	test("Android", () => {
		expect(
			deviceLabel(
				"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36",
			),
		).toBe("Android");
	});
	test("Mac", () => {
		expect(
			deviceLabel(
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
			),
		).toBe("Mac");
	});
	test("Windows, Linux, fallback", () => {
		expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
			"Windows",
		);
		expect(deviceLabel("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Linux");
		expect(deviceLabel("curl/8")).toBe("Browser");
	});
});

describe("pushSupport", () => {
	const g = globalThis as Record<string, unknown>;
	const saved = {
		window: g.window,
		navigator: g.navigator,
		Notification: g.Notification,
	};
	afterEach(() => {
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete g[k];
			else
				Object.defineProperty(g, k, {
					value: v,
					configurable: true,
					writable: true,
				});
		}
	});
	function stub(o: {
		ua: string;
		platform?: string;
		touch?: number;
		standalone?: boolean;
		sw?: boolean;
		push?: boolean;
		permission?: string;
	}) {
		const nav: Record<string, unknown> = {
			userAgent: o.ua,
			platform: o.platform ?? "",
			maxTouchPoints: o.touch ?? 0,
		};
		if (o.sw !== false) nav.serviceWorker = {};
		const win: Record<string, unknown> = {
			matchMedia: () => ({ matches: o.standalone === true }),
		};
		if (o.push !== false) win.PushManager = class {};
		win.Notification = { permission: o.permission ?? "default" };
		const def = (k: string, v: unknown) =>
			Object.defineProperty(g, k, {
				value: v,
				configurable: true,
				writable: true,
			});
		def("window", win);
		def("navigator", nav);
		def("Notification", win.Notification);
	}
	const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)";
	const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";

	test("iPhone not installed", () => {
		stub({ ua: IPHONE });
		expect(pushSupport()).toBe("ios-not-installed");
	});
	test("iPadOS (MacIntel + touch) not installed", () => {
		stub({ ua: MAC, platform: "MacIntel", touch: 5 });
		expect(pushSupport()).toBe("ios-not-installed");
	});
	test("iPhone standalone is supported", () => {
		stub({ ua: IPHONE, standalone: true });
		expect(pushSupport()).toBe("supported");
	});
	test("denied permission", () => {
		stub({ ua: MAC, permission: "denied" });
		expect(pushSupport()).toBe("denied");
	});
	test("no serviceWorker is unsupported", () => {
		stub({ ua: MAC, sw: false });
		expect(pushSupport()).toBe("unsupported");
	});
});

describe("readyRegistration", () => {
	const g = globalThis as unknown as { navigator?: unknown };
	const orig = g.navigator;
	afterEach(() => {
		Object.defineProperty(globalThis, "navigator", {
			value: orig,
			configurable: true,
		});
	});
	test("resolves null when ready never settles", async () => {
		Object.defineProperty(globalThis, "navigator", {
			value: { serviceWorker: { ready: new Promise(() => {}) } },
			configurable: true,
		});
		expect(await readyRegistration(20)).toBeNull();
	});
	test("resolves the registration when ready settles", async () => {
		const reg = { id: 1 };
		Object.defineProperty(globalThis, "navigator", {
			value: { serviceWorker: { ready: Promise.resolve(reg) } },
			configurable: true,
		});
		expect(await readyRegistration(20)).toBe(reg as never);
	});
});

describe("forgetThisDevicePush", () => {
	const mk = (o: { serverFails?: boolean } = {}) => {
		const calls: string[] = [];
		const sub = {
			endpoint: "https://push.example/x",
			unsubscribe: async () => {
				calls.push("browser");
			},
		};
		const server = async (ep: string) => {
			calls.push(`server:${ep}`);
			if (o.serverFails) throw new Error("LOCKED");
		};
		return { calls, sub, server };
	};
	test("unsubscribes on the server then in the browser", async () => {
		const { calls, sub, server } = mk();
		await forgetThisDevicePush(server, async () => sub);
		expect(calls).toEqual(["server:https://push.example/x", "browser"]);
	});
	test("a failing server call still unsubscribes in the browser", async () => {
		const { calls, sub, server } = mk({ serverFails: true });
		await forgetThisDevicePush(server, async () => sub);
		expect(calls).toEqual(["server:https://push.example/x", "browser"]);
	});
	test("no subscription means no calls", async () => {
		const { calls, server } = mk();
		await forgetThisDevicePush(server, async () => null);
		expect(calls).toEqual([]);
	});
	test("a throwing lookup does not throw", async () => {
		const { server } = mk();
		await forgetThisDevicePush(server, async () => {
			throw new Error("no sw");
		});
	});
	test("a hanging server call is time-boxed", async () => {
		const { sub } = mk();
		const t = Date.now();
		await forgetThisDevicePush(
			() => new Promise(() => {}),
			async () => sub,
			50,
		);
		expect(Date.now() - t).toBeLessThan(1000);
	});
});
