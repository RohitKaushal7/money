const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/** "Reminder 1 day before next charge (5 Dec)" — the row bell's tooltip and accessible name. */
export function reminderLabel(days: number, due: string): string {
	const [, m, d] = due.split("-").map(Number);
	const when = `${d} ${MONTHS[(m ?? 1) - 1]}`;
	return `Reminder ${days} ${days === 1 ? "day" : "days"} before next charge (${when})`;
}
