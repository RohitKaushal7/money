/**
 * The in-app route a service-worker "navigate" message asks for, or null when the message isn't one or the
 * url isn't a same-origin relative path (`//host` and `/\\host` are protocol-relative tricks, not paths).
 */
export function navigateTarget(data: unknown): string | null {
	if (!data || typeof data !== "object") return null;
	const { type, url } = data as { type?: unknown; url?: unknown };
	if (type !== "navigate" || typeof url !== "string") return null;
	if (!url.startsWith("/") || url.startsWith("//") || url.startsWith("/\\")) {
		return null;
	}
	return url;
}
