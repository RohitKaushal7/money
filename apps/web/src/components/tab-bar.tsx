import { haptics } from "@/lib/haptics";

/**
 * The app's one tab bar. On desktop an underlined strip, not pills. On a phone it becomes a segmented
 * control: a 48px pill group of 40px segments, the current one a raised chip, the shape a thumb expects.
 * Segments share the width equally, or by the length of their labels once there are more than three; a label that still can't fit truncates rather than wrapping or pushing
 * the group off-screen.
 *
 * Shared so pages can't drift into slightly different tabs. Generic over the key so each caller keeps its
 * own literal union and a typo in a key is a compile error rather than a tab that silently never activates.
 */
export function TabBar<K extends string>({
	tabs,
	active,
	onSelect,
	className,
}: {
	/** `count` = things waiting there; 0 or absent shows nothing */
	tabs: readonly { key: K; label: string; count?: number }[];
	active: K;
	onSelect: (key: K) => void;
	className?: string;
}) {
	return (
		<div
			role="tablist"
			className={`scrollbar-none flex gap-1 overflow-x-auto max-md:rounded-full max-md:bg-secondary max-md:p-1 md:border-border md:border-b ${className ?? ""}`}
		>
			{tabs.map((t) => (
				<button
					key={t.key}
					type="button"
					role="tab"
					aria-selected={t.key === active}
					onClick={() => {
						if (t.key !== active) haptics.selected();
						onSelect(t.key);
					}}
					className={`shrink-0 whitespace-nowrap text-sm transition-colors max-md:h-10 max-md:min-w-0 max-md:flex-1 max-md:truncate max-md:rounded-full ${tabs.length > 3 ? "max-md:basis-auto max-md:px-2" : "max-md:basis-0 max-md:px-2.5"} md:-mb-px md:border-b-2 md:px-3 md:py-2 ${
						t.key === active
							? "font-medium text-foreground max-md:bg-card max-md:shadow-sm md:border-foreground"
							: "text-muted-foreground hover:text-foreground md:border-transparent"
					}`}
				>
					{t.label}
					{!!t.count && (
						<span className="tnum ml-1 inline-block rounded-full bg-[var(--uncovered)] px-1.5 font-semibold text-[0.6875rem] text-neutral-950 leading-4">
							{t.count}
							<span className="sr-only"> to settle</span>
						</span>
					)}
				</button>
			))}
		</div>
	);
}
