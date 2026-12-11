import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
	// The release this bundle was built from, shown in the account menu. The git tag is the version: the build
	// hands it in as APP_VERSION (`git describe`, e.g. v1.8.0); "dev" when nothing did.
	define: {
		__APP_VERSION__: JSON.stringify(
			(process.env.APP_VERSION || "dev").replace(/^v/, ""),
		),
	},
	server: {
		port: 3001,
	},
	resolve: {
		tsconfigPaths: true,
	},
	plugins: [
		tailwindcss(),
		tanstackRouter({
			target: "react",
			autoCodeSplitting: true,
		}),
		react(),
		VitePWA({
			registerType: "autoUpdate",
			// Custom worker (src/sw.ts) so it can handle push alongside the precache.
			strategies: "injectManifest",
			srcDir: "src",
			filename: "sw.ts",
			injectManifest: {
				// No webmanifest here: the plugin adds manifest.webmanifest itself, and a second entry for it stops
				// the worker from starting at all.
				globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
			},
			manifest: {
				name: "money",
				short_name: "money",
				description:
					"Track your net worth and how much of your spending passive income covers.",
				// The splash and title bar of the installed app take the default (dark) theme's background, so
				// launching it doesn't flash cream before the first paint.
				theme_color: "#14110e",
				background_color: "#14110e",
				display: "standalone",
				start_url: "/",
				scope: "/",
			},
			pwaAssets: { disabled: false, config: true },
			devOptions: { enabled: true, type: "module" },
		}),
	],
});
