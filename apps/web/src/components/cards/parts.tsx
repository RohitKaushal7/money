import type { ReactNode } from "react";

/** A titled part of the Cards page. */
export function Section({
	title,
	aside,
	children,
}: {
	title: string;
	aside?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="flex flex-col gap-3">
			<div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
				<h2 className="font-display font-medium text-xl">{title}</h2>
				{aside && (
					<span className="tnum text-muted-foreground text-sm">{aside}</span>
				)}
			</div>
			{children}
		</section>
	);
}

export function Tag({
	children,
	tone,
}: {
	children: ReactNode;
	tone?: "warn" | "good";
}) {
	const tones = {
		warn: "bg-[var(--uncovered)]/15 text-[var(--uncovered)]",
		good: "bg-[var(--covered)]/15 text-[var(--covered)]",
	};
	return (
		<span
			className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${tone ? tones[tone] : "bg-secondary text-secondary-foreground"}`}
		>
			{children}
		</span>
	);
}

/** Facts on one line, separated by dots, each kept whole when the line wraps. */
export function Facts({ items }: { items: (string | null | undefined)[] }) {
	return items
		.filter((i) => i)
		.map((item, i) => (
			<span key={item}>
				{i > 0 && <span className="px-1 text-muted-foreground/60">·</span>}
				<span className="[text-wrap:pretty]">{item}</span>
			</span>
		));
}

/** A row that opens a card. */
export const CARD_ROW =
	"flex min-h-14 w-full cursor-pointer items-start gap-3 py-2.5 text-left transition-colors hover:bg-secondary/20 active:bg-secondary/40";
