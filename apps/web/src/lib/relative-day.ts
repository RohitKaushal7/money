/** "Today", "Tomorrow", "in 3 days", "Yesterday", "5 days ago" for a YYYY-MM-DD, against the device's calendar. */
export function relativeDay(iso: string, now = new Date()): string {
	const [y, m, d] = iso.split("-").map(Number);
	if (!y || !m || !d) return iso;
	const a = Date.UTC(y, m - 1, d);
	const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
	const days = Math.round((a - b) / 86_400_000);
	if (days === 0) return "Today";
	if (days === 1) return "Tomorrow";
	if (days === -1) return "Yesterday";
	return days > 0 ? `in ${days} days` : `${-days} days ago`;
}
