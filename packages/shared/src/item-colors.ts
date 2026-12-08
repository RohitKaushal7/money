/**
 * The colour a holding or recurring expense wears in the Plan lists and its editor: an *identity* colour,
 * there only so a row can be recognised at a glance.
 *
 * Deliberately a separate set from the category palette (`category-colors.ts`). Those five hues encode data
 * (which series is which) and are validated for colour-blind contrast all-pairs; borrowing them here would
 * make a subscription look like it belongs to a spending category. These carry no data at all: the name
 * beside the colour always says what the row is, so colour-blind contrast is not load-bearing.
 *
 * Stored as a key, not a colour, so each theme can resolve its own step (`--item-<key>` in the web app's
 * `index.css`) and an MCP client can only ever pick something the app knows how to draw.
 */
export const ITEM_COLORS = [
	"clay",
	"amber",
	"olive",
	"sage",
	"teal",
	"sky",
	"indigo",
	"plum",
	"rose",
	"stone",
] as const;
export type ItemColor = (typeof ITEM_COLORS)[number];

export const isItemColor = (v: unknown): v is ItemColor =>
	typeof v === "string" && (ITEM_COLORS as readonly string[]).includes(v);

/** The hues an unpicked item is dealt from. Stone, the neutral, is only ever a deliberate choice. */
const AUTO: readonly ItemColor[] = ITEM_COLORS.filter((c) => c !== "stone");

/**
 * The colour an item shows: the one picked for it, else one dealt from its name.
 *
 * Dealt from the name, not the id or the list position, so the colour survives a reorder, a re-sort and a
 * delete-and-recreate, and two devices agree without anything being stored. Case and spacing are ignored,
 * so renaming "netflix" to "Netflix" doesn't repaint it.
 */
export function itemColor(name: string, picked?: string | null): ItemColor {
	if (isItemColor(picked)) return picked;
	const key = name.trim().toLowerCase().replace(/\s+/g, " ");
	// FNV-1a: a few lines, no dependency, and spreads short similar names ("Jio", "Jio Fiber") well.
	let h = 0x811c9dc5;
	for (let i = 0; i < key.length; i++) {
		h ^= key.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return AUTO[(h >>> 0) % AUTO.length] as ItemColor;
}

/**
 * Up to two letters for an item's monogram: the first letter of the first two words ("Bengaluru Flat" →
 * "BF"), or the first letter alone for a one-word name ("Netflix" → "N"). Digits count as letters, so
 * "1Password" is "1". Symbols and emoji are skipped; a name with no letters at all gets "·".
 */
export function monogram(name: string): string {
	const words = name
		.split(/[\s\-_/·.]+/)
		.map((w) => w.match(/[\p{L}\p{N}]/u)?.[0])
		.filter((c): c is string => c != null);
	if (words.length === 0) return "·";
	return words.slice(0, 2).join("").toLocaleUpperCase();
}
