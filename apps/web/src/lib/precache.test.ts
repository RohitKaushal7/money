import { expect, test } from "bun:test";
import { uniquePrecacheEntries } from "./precache";

test("drops repeated URLs, keeping the first entry", () => {
	expect(
		uniquePrecacheEntries([
			{ url: "manifest.webmanifest", revision: "a" },
			"index.html",
			{ url: "manifest.webmanifest", revision: "b" },
			{ url: "index.html", revision: "c" },
			{ url: "favicon.svg", revision: null },
		]),
	).toEqual([
		{ url: "manifest.webmanifest", revision: "a" },
		"index.html",
		{ url: "favicon.svg", revision: null },
	]);
});
