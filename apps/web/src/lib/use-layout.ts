import { useIsPhone } from "@money/ui/hooks/use-media-query";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import {
	EVERYTHING,
	isHidden,
	type Layout,
	type LayoutId,
	normalize,
	presetOf,
	resolve,
	tabCount,
} from "./layout";
import { usePreference } from "./preferences";

/**
 * The layout in force right now: this phone's choice at phone width, everything on a wider screen. Read it
 * wherever a page decides whether to show investments or a tab.
 */
export function useLayout(): Layout & {
	id: LayoutId;
	phone: boolean;
	/** one tab only: the tab bar steps aside and the top bar carries the way to More */
	single: boolean;
} {
	const phone = useIsPhone();
	const [id] = usePreference("layout.id");
	const [custom] = usePreference("layout.custom");
	const layout = phone ? resolve(id, custom) : EVERYTHING;
	return {
		...layout,
		id: phone ? id : "everything",
		phone,
		single: phone && tabCount(layout) === 1,
	};
}

/** Pick a layout by id, or save an edited one — which reads as the preset it matches, else as Custom. */
export function useSetLayout() {
	const [, setId] = usePreference("layout.id");
	const [, setCustom] = usePreference("layout.custom");
	return {
		choose: (id: LayoutId) => setId(id),
		edit: (next: Layout) => {
			const n = normalize(next);
			const preset = presetOf(n);
			if (preset) setId(preset);
			else {
				setCustom(n);
				setId("custom");
			}
		},
	};
}

/**
 * Keeps a phone off pages its layout hides: a bookmark, a notification or a stale tab landing on Wealth
 * under "Spends only" is sent to the layout's start screen instead. Mounted once, by the app shell.
 */
export function useLayoutGuard() {
	const router = useRouter();
	const pathname = useRouterState({ select: (s) => s.location.pathname });
	const layout = useLayout();
	const hidden = layout.phone && isHidden(pathname, layout);
	useEffect(() => {
		if (hidden) router.history.replace(layout.start);
	}, [hidden, layout.start, router]);
}
