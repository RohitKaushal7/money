import { useEffect, useState } from "react";

/**
 * Which item's sheet is showing, seeded from a deep link's `openId` (now or when it arrives later).
 *
 * `id` outlives `open`, so a closing sheet keeps its content while it animates away; `key` changes on every
 * open, so each one starts from a fresh draft. `id: null` while open is the add-new sheet. Every way out
 * goes through `close`, which also tells the page to drop the link's search param.
 */
export function useItemSheet(openId: string | undefined, onClosed: () => void) {
	const [sheet, setSheet] = useState<{
		id: string | null;
		open: boolean;
		n: number;
	}>({ id: openId ?? null, open: openId != null, n: 0 });
	useEffect(() => {
		if (openId) setSheet((s) => ({ id: openId, open: true, n: s.n + 1 }));
	}, [openId]);
	return {
		...sheet,
		key: `${sheet.id ?? "new"}:${sheet.n}`,
		/** open an item's sheet, or `null` for a new one */
		show: (id: string | null) =>
			setSheet((s) => ({ id, open: true, n: s.n + 1 })),
		close: () => {
			setSheet((s) => ({ ...s, open: false }));
			onClosed();
		},
	};
}
