import { type ReactNode, useEffect, useState } from "react";

/**
 * The Tax page's few marks: a bar that says how much, a bar split into what is paid and what isn't, and a meter
 * against a limit. Every figure is written beside its mark, so the marks themselves are hidden from screen readers.
 */

/** "How much" bars are all one colour: longer means more, and nothing else. */
const AMOUNT = "var(--cat-1)";

/** False on the first paint, so a bar can grow to its size once. */
function useGrown(): boolean {
	const [grown, setGrown] = useState(false);
	useEffect(() => {
		const id = requestAnimationFrame(() => setGrown(true));
		return () => cancelAnimationFrame(id);
	}, []);
	return grown;
}
const GROW =
	"transition-[width] duration-500 ease-out motion-reduce:transition-none";
const pct = (n: number) => `${Math.max(0, Math.min(1, n)) * 100}%`;

const FILL = {
	amount: AMOUNT,
	covered: "var(--covered)",
	quiet: "color-mix(in oklab, var(--muted-foreground) 45%, var(--muted))",
} as const;

/** A bar from its row's own baseline; every row of a list shares one `max`. */
export function AmountBar({
	value,
	max,
	tone = "amount",
	thick,
}: {
	value: number;
	max: number;
	tone?: keyof typeof FILL;
	thick?: boolean;
}) {
	const grown = useGrown();
	return (
		<span
			aria-hidden="true"
			className={`block w-full ${thick ? "h-4" : "h-2"}`}
		>
			<span
				className={`block h-full min-w-0.5 rounded-r-[4px] ${GROW}`}
				style={{
					width: grown ? pct(max > 0 ? value / max : 0) : "0%",
					background: FILL[tone],
				}}
			/>
		</span>
	);
}

/** Name, bar, figure: one line of a ranked list. */
export function AmountRow({
	label,
	value,
	max,
	text,
}: {
	label: string;
	value: number;
	max: number;
	text: string;
}) {
	return (
		<span className="grid grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-3 text-sm">
			<span className="line-clamp-2 leading-tight">{label}</span>
			<AmountBar value={value} max={max} />
			<span className="tnum text-right">{text}</span>
		</span>
	);
}

const TONE = {
	paid: "var(--covered)",
	you: "var(--cat-1)",
	likely: "color-mix(in oklab, var(--covered) 40%, var(--muted))",
	left: "var(--uncovered)",
	/** paid too, so a quieter step of what the owner paid */
	filing: "color-mix(in oklab, var(--cat-1) 55%, var(--muted))",
} as const;

export interface Part {
	label: string;
	value: number;
	/** the figure as it should read */
	text: string;
	tone: keyof typeof TONE;
}

/** One whole in two or three parts, each named and written out underneath. */
export function SplitBar({ parts }: { parts: Part[] }) {
	const grown = useGrown();
	const shown = parts.filter((p) => p.value > 0);
	const total = shown.reduce((n, p) => n + p.value, 0);
	return (
		<div className="flex flex-col gap-2.5">
			<div
				aria-hidden="true"
				className={`flex h-4 gap-0.5 overflow-hidden rounded-[4px] ${GROW}`}
				style={{ width: grown ? "100%" : "0%" }}
			>
				{shown.map((p) => (
					<span
						key={p.label}
						className="h-full min-w-1"
						style={{ flexGrow: p.value / total, background: TONE[p.tone] }}
					/>
				))}
			</div>
			<ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
				{shown.map((p) => (
					<li key={p.label} className="flex items-center gap-2">
						<span
							aria-hidden="true"
							className="size-2.5 rounded-[3px]"
							style={{ background: TONE[p.tone] }}
						/>
						<span className="text-muted-foreground">{p.label}</span>
						<span className="tnum">{p.text}</span>
					</li>
				))}
			</ul>
		</div>
	);
}

/** How much of a limit is used, and, when trying something, how much more would be. */
export function Meter({
	used,
	added = 0,
	limit,
	tone = "covered",
}: {
	used: number;
	added?: number;
	limit: number;
	tone?: "covered" | "uncovered";
}) {
	const grown = useGrown();
	const color = `var(--${tone})`;
	const part = (n: number) => (limit > 0 && grown ? pct(n / limit) : "0%");
	return (
		<span
			aria-hidden="true"
			className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full"
			style={{ background: `color-mix(in oklab, ${color} 20%, transparent)` }}
		>
			<span
				className={`block h-full ${GROW}`}
				style={{ width: part(used), background: color }}
			/>
			{added > 0 && (
				<span
					className={`block h-full min-w-1 ${GROW}`}
					style={{
						width: part(added),
						background: `color-mix(in oklab, ${color} 60%, transparent)`,
					}}
				/>
			)}
		</span>
	);
}

/** A line under a mark: what is on its left end and what is on its right. */
export function Ends({ from, to }: { from: ReactNode; to: ReactNode }) {
	return (
		<span className="tnum flex flex-wrap justify-between gap-x-4 text-muted-foreground text-xs">
			<span>{from}</span>
			<span>{to}</span>
		</span>
	);
}
