import { Sheet, SheetRow } from "@money/ui/components/sheet";
import { useNavigate } from "@tanstack/react-router";
import {
	EyeOff,
	LayoutGrid,
	type LucideIcon,
	Receipt,
	Settings2,
	SlidersHorizontal,
} from "lucide-react";
import { useState } from "react";
import { haptics } from "@/lib/haptics";
import { type LayoutId, PRESET_IDS, PRESETS } from "@/lib/layout";
import { usePreference } from "@/lib/preferences";
import { useLayout, useSetLayout } from "@/lib/use-layout";

const ICON: Record<LayoutId, LucideIcon> = {
	everything: LayoutGrid,
	spends: Receipt,
	private: EyeOff,
	custom: SlidersHorizontal,
};

/**
 * The phone top bar's layout switch: one tap to go from everything to "Spends only" before handing the
 * phone over, and one tap back. Editing what a layout shows lives in Settings → On this phone.
 *
 * The icon says which kind of layout is on, so a phone left in "No investments" doesn't look like the app
 * has lost your holdings.
 */
export function LayoutSwitch() {
	const [open, setOpen] = useState(false);
	const layout = useLayout();
	const { choose } = useSetLayout();
	const [custom] = usePreference("layout.custom");
	const navigate = useNavigate();
	const Icon = ICON[layout.id] ?? LayoutGrid;
	const ids: LayoutId[] = [...PRESET_IDS, "custom"];
	const customDiffers =
		JSON.stringify(custom) !== JSON.stringify(PRESETS.everything.layout);

	return (
		<>
			<button
				type="button"
				onClick={() => setOpen(true)}
				aria-label={`Layout: ${layout.id === "custom" ? "Custom" : PRESETS[layout.id as keyof typeof PRESETS]?.label}. Tap to switch.`}
				className={`pressable flex size-11 items-center justify-center rounded-full ${
					layout.id === "everything" ? "text-muted-foreground" : "text-primary"
				}`}
			>
				<Icon className="size-[1.2rem]" />
			</button>
			<Sheet
				open={open}
				onOpenChange={setOpen}
				title="Show on this phone"
				description="Only changes what this phone shows. Your data and reminders stay as they are."
			>
				<div className="flex flex-col gap-1">
					{ids
						// Custom is offered once there's a custom mix to go back to.
						.filter(
							(id) =>
								id !== "custom" || customDiffers || layout.id === "custom",
						)
						.map((id) => {
							const RowIcon = ICON[id];
							const preset = id === "custom" ? null : PRESETS[id];
							return (
								<SheetRow
									key={id}
									selected={layout.id === id}
									onClick={() => {
										if (layout.id !== id) haptics.selected();
										choose(id);
										setOpen(false);
									}}
								>
									<span className="flex items-center gap-3">
										<span className="grid size-9 shrink-0 place-items-center rounded-xl bg-secondary">
											<RowIcon className="size-[1.125rem]" />
										</span>
										<span className="min-w-0">
											<span className="block">{preset?.label ?? "Custom"}</span>
											<span className="block truncate font-normal text-muted-foreground text-sm">
												{preset?.hint ?? "Your own mix"}
											</span>
										</span>
									</span>
								</SheetRow>
							);
						})}
					<SheetRow
						onClick={() => {
							setOpen(false);
							navigate({ to: "/settings", search: { tab: "layout" } });
						}}
						className="text-muted-foreground"
					>
						<span className="flex items-center gap-3">
							<span className="grid size-9 shrink-0 place-items-center rounded-xl">
								<Settings2 className="size-[1.125rem]" />
							</span>
							Edit layouts…
						</span>
					</SheetRow>
				</div>
			</Sheet>
		</>
	);
}
