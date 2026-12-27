import type { ForecastHolding } from "@money/shared";
import { formatDate } from "@money/shared";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Monogram } from "@/components/plan/item-sheet";
import { useMoney } from "@/lib/currency";

/** A headline figure over its caption. */
export function Figure({
	label,
	value,
	strong,
}: {
	label: string;
	value: string;
	strong?: boolean;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-0.5">
			<span className="text-muted-foreground text-xs">{label}</span>
			<span
				className={`tnum font-display font-medium ${strong ? "text-2xl" : "text-xl max-md:text-lg"}`}
			>
				{value}
			</span>
		</div>
	);
}

/** One holding: what it earns a year on the left, what that costs in tax on the right. Opens its editor. */
export function HoldingRow({
	h,
	note,
	onOpen,
}: {
	h: ForecastHolding;
	/** anything the row should say beside the income */
	note?: ReactNode;
	onOpen: () => void;
}) {
	const { fmt } = useMoney();
	const details = [
		h.yearlyIncome !== null ? `${fmt(h.yearlyIncome)} a year` : fmt(h.value),
		h.status === "matured"
			? "Matured"
			: h.maturityDate
				? `matures ${formatDate(h.maturityDate)}`
				: null,
		h.status === "inactive" ? "Switched off" : null,
		h.taxFree ? "tax-free" : null,
		note,
	].filter(Boolean);
	return (
		<li className="border-border border-b last:border-b-0">
			<button
				type="button"
				onClick={onOpen}
				aria-label={`Open ${h.name}`}
				className="flex min-h-14 w-full cursor-pointer items-center gap-3 py-2 text-left transition-colors hover:bg-secondary/20 active:bg-secondary/40"
			>
				<Monogram name={h.name} size="sm" />
				<span className="min-w-0 flex-1">
					<span className="block truncate text-sm">{h.name}</span>
					<span className="block text-muted-foreground text-xs">
						{details.map((d, i) => (
							// a phrase wraps whole, so a date is never split across lines
							<span key={i} className="inline-block whitespace-pre">
								{i > 0 && " · "}
								{d}
							</span>
						))}
					</span>
				</span>
				{h.tax !== null && !h.taxFree && (
					<span className="tnum shrink-0 text-sm">
						{fmt(h.tax)}
						<span className="text-muted-foreground text-xs"> tax</span>
					</span>
				)}
				<ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
			</button>
		</li>
	);
}

/** A titled list inside the section. */
export function Block({
	title,
	hint,
	action,
	children,
}: {
	title: string;
	hint?: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1">
			<div className="flex items-center justify-between gap-3">
				<div className="flex min-w-0 flex-col">
					<h3 className="font-medium text-sm">{title}</h3>
					{hint && (
						<span className="text-muted-foreground text-xs">{hint}</span>
					)}
				</div>
				{action}
			</div>
			{children}
		</div>
	);
}
