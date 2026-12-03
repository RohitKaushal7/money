import { expect, test } from "bun:test";
import { relativeDay } from "./relative-day";

const now = new Date(2026, 11, 4, 15, 0);
test("relativeDay", () => {
	expect(relativeDay("2026-12-04", now)).toBe("Today");
	expect(relativeDay("2026-12-05", now)).toBe("Tomorrow");
	expect(relativeDay("2026-12-07", now)).toBe("in 3 days");
	expect(relativeDay("2026-12-03", now)).toBe("Yesterday");
	expect(relativeDay("2026-11-29", now)).toBe("5 days ago");
	expect(relativeDay("junk", now)).toBe("junk");
});
