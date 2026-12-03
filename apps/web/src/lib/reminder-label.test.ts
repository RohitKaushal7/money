import { expect, test } from "bun:test";
import { reminderLabel } from "./reminder-label";

test("singular and plural days, day-first short date", () => {
	expect(reminderLabel(1, "2026-12-05")).toBe(
		"Reminder 1 day before next charge (5 Dec)",
	);
	expect(reminderLabel(7, "2027-01-15")).toBe(
		"Reminder 7 days before next charge (15 Jan)",
	);
	expect(reminderLabel(0, "2026-03-01")).toBe(
		"Reminder 0 days before next charge (1 Mar)",
	);
});
