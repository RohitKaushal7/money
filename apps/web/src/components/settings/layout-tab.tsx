import { Select } from "@money/ui/components/select";
import { useIsPhone } from "@money/ui/hooks/use-media-query";
import {
	EyeOff,
	LayoutGrid,
	type LucideIcon,
	PiggyBank,
	Receipt,
	SlidersHorizontal,
	TrendingUp,
	Wallet,
} from "lucide-react";
import {
	IconTile,
	ListGroup,
	ROW_CLASS,
	RowText,
	SwitchRow,
} from "@/components/list-group";
import { haptics } from "@/lib/haptics";
import {
	EVERYTHING,
	type LayoutId,
	PRESET_IDS,
	PRESETS,
	resolve,
	TAB_ORDER,
	TAB_PATH,
	type TabKey,
} from "@/lib/layout";
import { usePreference } from "@/lib/preferences";
import { useSetLayout } from "@/lib/use-layout";

const PRESET_ICON: Record<LayoutId, LucideIcon> = {
	everything: LayoutGrid,
	spends: Receipt,
	private: EyeOff,
	custom: SlidersHorizontal,
};
const TAB: Record<TabKey, { label: string; icon: LucideIcon }> = {
	home: { label: "Home", icon: LayoutGrid },
	spending: { label: "Spending", icon: TrendingUp },
	plan: { label: "Plan", icon: PiggyBank },
	wealth: { label: "Wealth", icon: Wallet },
};

/**
 * Settings → On this phone: pick a layout, or build one. Any switch flipped here saves the result as the
 * layout in force — reading as the preset it happens to match, else as Custom.
 *
 * Reads the stored choice directly rather than through `useLayout`, which reports "everything" on a wide
 * screen; here the owner is editing the phone's layout, whatever this screen's width.
 */
export function LayoutTab() {
	const phone = useIsPhone();
	const [id] = usePreference("layout.id");
	const [custom] = usePreference("layout.custom");
	const { choose, edit } = useSetLayout();
	const current = resolve(id, custom);
	const customDiffers = JSON.stringify(custom) !== JSON.stringify(EVERYTHING);
	const cards: LayoutId[] = [
		...PRESET_IDS,
		...(customDiffers || id === "custom" ? (["custom"] as const) : []),
	];

	return (
		<div className="flex flex-col gap-7">
			{!phone && (
				<p className="rounded-xl border border-border bg-card px-4 py-3 text-muted-foreground text-sm">
					These apply when the app is phone-sized. This screen always shows
					everything.
				</p>
			)}

			<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
				{cards.map((cid) => {
					const Icon = PRESET_ICON[cid];
					const preset = cid === "custom" ? null : PRESETS[cid];
					const on = id === cid;
					return (
						<button
							key={cid}
							type="button"
							aria-pressed={on}
							onClick={() => {
								if (!on) haptics.selected();
								choose(cid);
							}}
							className={`pressable flex min-h-24 flex-col items-start gap-1.5 rounded-2xl border p-3 text-left transition-colors ${
								on
									? "border-primary bg-primary/10"
									: "border-border bg-card active:bg-secondary/70"
							}`}
						>
							<Icon
								className={`size-5 ${on ? "text-primary" : "text-muted-foreground"}`}
							/>
							<span className="font-medium text-sm">
								{preset?.label ?? "Custom"}
							</span>
							<span className="text-muted-foreground text-xs leading-snug">
								{preset?.hint ?? "Your own mix"}
							</span>
						</button>
					);
				})}
			</div>

			<ListGroup
				label="Tabs"
				footer="With a single tab the tab bar steps aside; More is then in the top bar."
			>
				{TAB_ORDER.map((k) => {
					const { label, icon: Icon } = TAB[k];
					const locked = k === "wealth" && !current.investments;
					return (
						<SwitchRow
							key={k}
							on={current.tabs[k]}
							disabled={locked}
							onToggle={() =>
								edit({
									...current,
									tabs: { ...current.tabs, [k]: !current.tabs[k] },
								})
							}
							icon={<Icon className="size-[1.125rem]" />}
							label={label}
							hint={locked ? "Needs investments switched on" : undefined}
						/>
					);
				})}
			</ListGroup>

			<ListGroup
				label="Money"
				footer="Off hides your holdings, the coverage ratio, Wealth, Reconcile and Tax — anything that shows what you own. Totals and reminders keep working."
			>
				<SwitchRow
					on={current.investments}
					onToggle={() =>
						edit({
							...current,
							investments: !current.investments,
							// Switching investments back on brings Wealth back with them.
							tabs: current.investments
								? current.tabs
								: { ...current.tabs, wealth: true },
						})
					}
					icon={<Wallet className="size-[1.125rem]" />}
					label="Investments"
				/>
				<div className={ROW_CLASS}>
					<IconTile>
						<LayoutGrid className="size-[1.125rem]" />
					</IconTile>
					<RowText label="Opens on" />
					<Select
						value={current.start}
						onValueChange={(v) =>
							edit({ ...current, start: v as typeof current.start })
						}
						options={TAB_ORDER.filter((k) => current.tabs[k]).map((k) => ({
							value: TAB_PATH[k],
							label: TAB[k].label,
						}))}
						sheetTitle="Opens on"
						aria-label="Opens on"
						className="w-auto border-0 bg-transparent text-muted-foreground dark:bg-transparent"
					/>
				</div>
			</ListGroup>
		</div>
	);
}
