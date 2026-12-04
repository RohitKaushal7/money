import { readFileSync } from "node:fs";
import { createContext, UNLOCK_HEADER } from "@money/api/context";
import { handleMcp } from "@money/api/mcp/handler";
import { startNotificationScheduler } from "@money/api/notifications/scheduler";
import { appRouter } from "@money/api/routers/index";
import { auth } from "@money/auth";
import { env } from "@money/env/server";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { type Context, Hono } from "hono";
import { serveStatic } from "hono/bun";
import { cors } from "hono/cors";
import { logger } from "hono/logger";

const app = new Hono();

app.use(logger());
app.use(
	"/*",
	cors({
		origin: env.CORS_ORIGIN ?? env.BETTER_AUTH_URL,
		allowMethods: ["GET", "POST", "OPTIONS"],
		// x-unlock-token carries the screen-lock pass; without it here the browser drops the header in dev,
		// where the SPA (:3001) and the API (:3000) are different origins, and every call reads as locked.
		allowHeaders: ["Content-Type", "Authorization", UNLOCK_HEADER],
		credentials: true,
	}),
);

// Liveness probe for the container healthcheck — cheap, no DB/session, always plain text.
app.get("/healthz", (c) => c.text("OK"));

app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));

/** The deployed app's version — the web app's, which is what a release bumps. */
function appVersion(): string {
	try {
		const pkg = JSON.parse(
			readFileSync(new URL("../../web/package.json", import.meta.url), "utf8"),
		) as { version?: string };
		return pkg.version ?? "0.0.0";
	} catch {
		return "0.0.0";
	}
}
const version = appVersion();

// Claude Code's MCP endpoint. Registered before the `/*` middleware below so a request here never builds a
// cookie session or falls through to the SPA: /mcp authenticates with a Bearer access token and nothing else.
app.all("/mcp", (c) => handleMcp(c.req.raw, { version }));

// An MCP client probes for OAuth before it uses its Bearer token. /mcp has no OAuth, so those probes, and any
// other path under /mcp, get a plain 404 here rather than the SPA's index.html with a 200 below.
const notFound = (c: Context) => c.text("Not Found", 404);
app.all("/.well-known/oauth-*", notFound);
app.all("/.well-known/openid-configuration", notFound);
app.all("/mcp/*", notFound);

export const apiHandler = new OpenAPIHandler(appRouter, {
	plugins: [
		new OpenAPIReferencePlugin({
			schemaConverters: [new ZodToJsonSchemaConverter()],
		}),
	],
	interceptors: [
		onError((error) => {
			console.error(error);
		}),
	],
});

export const rpcHandler = new RPCHandler(appRouter, {
	interceptors: [
		onError((error) => {
			console.error(error);
		}),
	],
});

app.use("/*", async (c, next) => {
	const context = await createContext({ context: c });

	const rpcResult = await rpcHandler.handle(c.req.raw, {
		prefix: "/rpc",
		context: context,
	});

	if (rpcResult.matched) {
		return rpcResult.response;
	}

	// The OpenAPI reference is a DEV surface. Its procedures are auth-gated, but the generated spec is not:
	// mounted in production it hands an unauthenticated visitor the full API shape — every route, every
	// input schema — which is free reconnaissance against someone's self-hosted finances. Nothing in the
	// app consumes it at runtime, so it simply does not exist in a production build.
	if (env.NODE_ENV !== "production") {
		const apiResult = await apiHandler.handle(c.req.raw, {
			prefix: "/api-reference",
			context: context,
		});

		if (apiResult.matched) {
			return apiResult.response;
		}
	}

	await next();
});

const NO_CACHE_PATHS = new Set([
	"/sw.js",
	"/registerSW.js",
	"/manifest.webmanifest",
]);

// In production this same container serves the built web SPA (single origin — see the deploy setup).
// The API middleware above already returns for /rpc, /api-reference, and /api/auth/*; everything else is
// either a static asset or a client-side route, so any unmatched path falls back to index.html.
if (env.NODE_ENV === "production") {
	// The worker and its bootstrap must never be served stale by a browser or CDN (Cloudflare caches .js for
	// hours by default), or a fixed worker can't replace a broken one.
	app.use("/*", async (c, next) => {
		await next();
		if (NO_CACHE_PATHS.has(c.req.path)) c.header("Cache-Control", "no-cache");
	});
	app.use("/*", serveStatic({ root: "./apps/web/dist" }));
	app.get("*", serveStatic({ path: "./apps/web/dist/index.html" }));
}

// Daily 09:00 IST reminder push. Never in tests; a no-op to import elsewhere.
if (env.NODE_ENV !== "test") startNotificationScheduler();

export default app;
