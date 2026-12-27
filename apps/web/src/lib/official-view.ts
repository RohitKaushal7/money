import {
	type AisFile,
	INTEREST_CATEGORIES,
	type ItrFile,
	payerName,
	type ReturnDifferences,
	reportedPayers,
} from "@money/shared";

/** How the Tax page words the official figures. Differences are stated, never judged. */

type Fmt = (inr: number) => string;

/** "ALPHA CAPITAL SERVICES PRIVATE LIMITED" → "Alpha Capital Services"; short words stay as initials. */
export function payerTitle(raw: string): string {
	const name = payerName(raw);
	if (!name) return "Unnamed payer";
	return name
		.split(" ")
		.map((w, i) =>
			(i === 0 && w.length <= 3) || !/[AEIOUY]/.test(w)
				? w
				: w[0] + w.slice(1).toLowerCase(),
		)
		.join(" ");
}

const DATE = new Intl.DateTimeFormat("en-IN", {
	day: "numeric",
	month: "short",
	year: "numeric",
	timeZone: "UTC",
});
/** "30 Sep 2026", with the month always three letters */
export function dayOf(iso: string): string {
	return DATE.format(new Date(`${iso}T00:00:00Z`)).replace("Sept", "Sep");
}

const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

/** What a file would add, before it is saved. */
export function previewOf(
	file: AisFile | ItrFile,
	fmt: Fmt,
): { title: string; rows: [label: string, value: string][]; notes: string[] } {
	if (file.kind === "itr") {
		const f = file.figures;
		return {
			title: `Return for ${file.fy}`,
			rows: [
				["Total income", fmt(f.totalIncome)],
				["Tax", fmt(f.tax)],
				["Deducted before filing", fmt(f.tds)],
				["Paid before filing", fmt(f.taxPaid)],
				f.balance < 0
					? ["Refund", fmt(-f.balance)]
					: ["Left to pay on filing", fmt(f.balance)],
			],
			notes: [],
		};
	}
	const payers = reportedPayers(file.lines);
	const income = payers.flatMap((p) => p.income);
	const interest = income.filter((i) =>
		INTEREST_CATEGORIES.includes(i.category),
	);
	const from = payers.filter((p) =>
		p.income.some((i) => INTEREST_CATEGORIES.includes(i.category)),
	).length;
	const total = (of: typeof income) => sum(of.map((i) => i.amount));
	const taken = (of: typeof income) => sum(of.map((i) => i.tds));
	const kind = (c: string) => income.filter((i) => i.category === c);
	const salary = kind("salary");
	const paid = sum(
		file.lines
			.filter((l) => l.source === "paid" && l.forFy === file.fy)
			.map((l) => l.amount),
	);
	const rows: [string, string][] = [];
	if (interest.length > 0) {
		rows.push([
			"Interest",
			`${fmt(total(interest))} from ${from} payer${from === 1 ? "" : "s"}`,
		]);
		rows.push(["Tax deducted on it", fmt(taken(interest))]);
	}
	if (total(kind("dividend")) > 0)
		rows.push(["Dividends", fmt(total(kind("dividend")))]);
	if (salary.length > 0)
		rows.push([
			"Salary",
			`${fmt(total(salary))}, with ${fmt(taken(salary))} deducted`,
		]);
	if (paid > 0) rows.push(["Tax paid directly", fmt(paid)]);
	const notes = [
		file.lines.length === 0 ? "Nothing has been reported yet." : null,
		file.skipped.length > 0
			? `Left out: ${file.skipped.map((s) => `${s.name} (${s.count})`).join(", ")}`
			: null,
		file.unread.length > 0
			? `Couldn't be read, so not counted: ${file.unread.map((u) => `${payerTitle(u.name)} (${fmt(u.amount)})`).join(", ")}`
			: null,
	];
	return {
		title: `AIS for ${file.fy}${file.reportedTo ? `, up to ${dayOf(file.reportedTo)}` : ""}`,
		rows,
		notes: notes.filter((n) => n !== null),
	};
}

/** What saving this would replace, if anything, and whether that is the newer of the two. */
export function replaces(
	have: { fileDate: string | null } | undefined,
	file: { fileDate: string | null },
): { text: string; older: boolean } | null {
	if (!have) return null;
	if (!have.fileDate)
		return { text: "Replaces the one you have.", older: false };
	const older = file.fileDate !== null && file.fileDate < have.fileDate;
	return {
		text: older
			? `The one you have is newer, from ${dayOf(have.fileDate)}. This would replace it.`
			: `Replaces the one from ${dayOf(have.fileDate)}.`,
		older,
	};
}

export function tdsDifference(
	d: ReturnDifferences["tds"][number],
	fmt: Fmt,
): string {
	const gap = fmt(Math.abs(d.claimed - d.reported));
	if (d.payer === null)
		return `The return claims ${gap} of TDS from ${d.tan}, which isn't in the AIS.`;
	const payer = payerTitle(d.payer);
	if (d.claimed === 0)
		return `The AIS shows ${gap} of TDS from ${payer} that the return doesn't claim.`;
	return d.claimed > d.reported
		? `The return claims ${gap} more TDS from ${payer} than the AIS shows.`
		: `The AIS shows ${gap} more TDS from ${payer} than the return claims.`;
}

const KIND = {
	salary: "Salary",
	interest: "Interest",
	dividends: "Dividends",
} as const;

export function incomeDifference(
	d: ReturnDifferences["income"][number],
	commission: number,
	fmt: Fmt,
): string {
	const text = `${KIND[d.kind]}: ${fmt(d.filed)} in the return, ${fmt(d.reported)} in the AIS.`;
	const gap = d.filed - d.reported;
	// Commission is often filed along with interest; only worth saying when it would about explain the gap.
	return d.kind === "interest" &&
		gap > 0 &&
		Math.abs(gap - commission) <= gap / 10
		? `${text} ${fmt(commission)} of commission or other income in the AIS may be counted there.`
		: text;
}
