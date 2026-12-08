/**
 * Phone layouts: which tabs, and whether anything about investments, show on this phone.
 *
 * A layout is a *view* choice, like the privacy toggle: it lives in this device's preferences, changes
 * nothing stored, and leaves totals, coverage and reminders exactly as they were. The desktop ignores it —
 * the point is a phone that can be handed to a friend, or kept to the one screen used day to day.
 *
 * Pure rules only; the hooks that read preferences and the screen size are in `use-layout.ts`.
 */

export type TabKey = "home" | "spending" | "plan" | "wealth";
export type StartPath = "/" | "/spending" | "/plan" | "/wealth";

export interface Layout {
	tabs: Record<TabKey, boolean>;
	/** holdings, coverage, Wealth, Reconcile, Tax — everything that shows what you own */
	investments: boolean;
	/** the tab the app opens on, and where a hidden page sends you */
	start: StartPath;
}

export const TAB_PATH: Record<TabKey, StartPath> = {
	home: "/",
	spending: "/spending",
	plan: "/plan",
	wealth: "/wealth",
};
export const TAB_ORDER: TabKey[] = ["home", "spending", "plan", "wealth"];

export const PRESETS = {
	everything: {
		label: "Everything",
		hint: "All tabs and investments",
		layout: {
			tabs: { home: true, spending: true, plan: true, wealth: true },
			investments: true,
			start: "/",
		},
	},
	spends: {
		label: "Spends only",
		hint: "Subscriptions and bills, nothing else",
		layout: {
			tabs: { home: false, spending: false, plan: true, wealth: false },
			investments: false,
			start: "/plan",
		},
	},
	private: {
		label: "No investments",
		hint: "Every tab, minus holdings and wealth",
		layout: {
			tabs: { home: true, spending: true, plan: true, wealth: false },
			investments: false,
			start: "/",
		},
	},
} satisfies Record<string, { label: string; hint: string; layout: Layout }>;

export type PresetId = keyof typeof PRESETS;
export type LayoutId = PresetId | "custom";
export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];

export const EVERYTHING: Layout = PRESETS.everything.layout;

/**
 * A layout made consistent, whatever was stored or toggled:
 * - investments off takes Wealth with it — that tab is nothing but what you own;
 * - at least one tab stays, Plan if nothing else, so the app never opens onto nothing;
 * - the start screen is a tab that is showing, else the first one that is.
 */
export function normalize(l: Layout): Layout {
	const tabs = { ...EVERYTHING.tabs, ...l.tabs };
	if (!l.investments) tabs.wealth = false;
	if (!TAB_ORDER.some((k) => tabs[k])) tabs.plan = true;
	const startKey = TAB_ORDER.find((k) => TAB_PATH[k] === l.start);
	const start =
		startKey && tabs[startKey]
			? l.start
			: TAB_PATH[TAB_ORDER.find((k) => tabs[k]) ?? "plan"];
	return { tabs, investments: !!l.investments, start };
}

/** The layout an id stands for; `custom` is whatever the owner last built. */
export function resolve(id: LayoutId, custom: Layout): Layout {
	return normalize(
		id === "custom" ? custom : (PRESETS[id]?.layout ?? EVERYTHING),
	);
}

/** The preset a layout is identical to, if any — so building "Spends only" by hand reads as Spends only. */
export function presetOf(l: Layout): PresetId | null {
	const n = JSON.stringify(normalize(l));
	return (
		PRESET_IDS.find(
			(id) => JSON.stringify(normalize(PRESETS[id].layout)) === n,
		) ?? null
	);
}

/** Pages that only show what you own, hidden with investments. */
const OWNERSHIP_PATHS = ["/wealth", "/reconcile", "/tax"];

/**
 * Whether a path is hidden under a layout. Settings, More and anything that isn't a destination are always
 * reachable — More → Settings is the way back out of any layout.
 */
export function isHidden(pathname: string, l: Layout): boolean {
	const under = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
	if (!l.investments && OWNERSHIP_PATHS.some(under)) return true;
	return TAB_ORDER.some((k) => {
		const p = TAB_PATH[k];
		return !l.tabs[k] && (p === "/" ? pathname === "/" : under(p));
	});
}

/** How many tabs show. With one, the tab bar has nothing to switch between and steps aside. */
export const tabCount = (l: Layout) =>
	TAB_ORDER.filter((k) => l.tabs[k]).length;
