export type PrecacheEntry = string | { url: string; revision: string | null };

/**
 * Workbox refuses to start when one URL appears twice in the precache list
 * (`add-to-cache-list-conflicting-entries`), which leaves the app with no service worker and so no push.
 * The build should never list a file twice; this keeps one stray duplicate from taking the worker down.
 */
export function uniquePrecacheEntries(
	entries: PrecacheEntry[],
): PrecacheEntry[] {
	const seen = new Set<string>();
	return entries.filter((e) => {
		const url = typeof e === "string" ? e : e.url;
		if (seen.has(url)) return false;
		seen.add(url);
		return true;
	});
}
