import {
	ITEM_COLORS,
	type ItemColor,
	itemColor,
	monogram,
} from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Dialog, DialogContent } from "@money/ui/components/dialog";
import { Select } from "@money/ui/components/select";
import { cn } from "@money/ui/lib/utils";
import { Check, ChevronRight } from "lucide-react";
import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useId,
	useState,
} from "react";
import { haptics } from "@/lib/haptics";

/**
 * The parts the holding, expense and card sheets are built from.
 *
 * The shape is the iOS Settings / Wallet one: a hero that says what the item is and what it costs, then
 * grouped rows of `label … value ›`. Tapping a row opens its editor *in place*, under the row, one at a time,
 * the way Calendar opens a date wheel inside an event. Nothing stacks a second sheet over the first: there is
 * one surface, one focus trap, one Save.
 *
 * Saving is explicit. The sheet keeps a draft, the Save bar lights up once the draft differs from what is
 * stored, and closing a sheet with unsaved changes asks first, whether by the ✕, a swipe down, Escape or a
 * tap on the backdrop.
 */

/** An item colour as CSS. Themed: each key resolves to its own step in light and dark (`--item-*`). */
export const itemVar = (key: ItemColor) => `var(--item-${key})`;
/** Text on a solid item colour: the light theme's steps are dark, the dark theme's are light. */
const ON_ACCENT = "text-white dark:text-neutral-950";
export const tint = (c: string, pct: number) =>
	`color-mix(in oklab, ${c} ${pct}%, transparent)`;

// ── monogram ──────────────────────────────────────────────────────────────────────────────────────────
const MONO_SIZE = {
	sm: "size-8 rounded-[10px] text-xs",
	md: "size-9 rounded-xl text-[0.8125rem]",
	lg: "size-14 rounded-2xl text-xl",
} as const;

/**
 * The item's initials on a tint of its colour: what a logo would be, if the app fetched logos. It carries no
 * information the name beside it doesn't, so it is hidden from screen readers.
 */
export function Monogram({
	name,
	color,
	size = "md",
	className,
}: {
	name: string;
	/** the stored pick; absent = dealt from the name */
	color?: string | null;
	size?: keyof typeof MONO_SIZE;
	className?: string;
}) {
	const c = itemVar(itemColor(name, color));
	return (
		<span
			aria-hidden="true"
			className={cn(
				"grid shrink-0 select-none place-items-center font-semibold tracking-tight",
				MONO_SIZE[size],
				className,
			)}
			style={{ background: tint(c, 18), color: c }}
		>
			{monogram(name || "?")}
		</span>
	);
}

// ── the sheet ─────────────────────────────────────────────────────────────────────────────────────────
/**
 * A bottom sheet on a phone, a centred dialog on a desktop (the shared `Dialog` decides), with the Save bar
 * pinned to its foot and a guard on every way out while there are unsaved changes.
 *
 * The guard is inline rather than a second dialog: the Save bar turns into "Discard changes?" with the two
 * answers, right where the thumb is. A controlled sheet simply stays open while it asks.
 */
export function ItemSheet({
	open,
	label,
	accent,
	dirty,
	canSave,
	saveLabel,
	pending,
	hint,
	onSave,
	onClose,
	children,
}: {
	open: boolean;
	/** what screen readers announce the sheet as; the visible name is the hero's */
	label: string;
	/** the item's colour, for the top edge and the Save button */
	accent: string;
	dirty: boolean;
	canSave: boolean;
	saveLabel: string;
	pending?: boolean;
	/** why Save is off, when it is off for a reason the person can fix ("Add a name") */
	hint?: string;
	onSave: () => void;
	/** the sheet really is closing: no unsaved changes, or they were discarded */
	onClose: () => void;
	children: ReactNode;
}) {
	const [confirming, setConfirming] = useState(false);
	// A fresh open never starts mid-question.
	useEffect(() => {
		if (open) setConfirming(false);
	}, [open]);
	// Changes in an open sheet survive a reload or a closed tab only by being saved, so say so on the way out.
	useEffect(() => {
		if (!open || !dirty) return;
		const warn = (e: BeforeUnloadEvent) => e.preventDefault();
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [open, dirty]);

	const requestClose = () => {
		if (dirty) {
			haptics.armed();
			setConfirming(true);
		} else onClose();
	};

	return (
		<Dialog open={open} onOpenChange={(o) => !o && requestClose()}>
			<DialogContent
				// The hero carries the visible name; the dialog's own title row is left holding only the ✕.
				title={label}
				hideTitle
				className="border-t-2 sm:max-w-md"
				style={{ borderTopColor: accent }}
			>
				<form
					onSubmit={(e) => {
						e.preventDefault();
						if (canSave && dirty && !pending) onSave();
					}}
					className="-mt-6 flex flex-col gap-4 max-md:-mt-2"
				>
					{children}
					<SaveBar
						confirming={confirming}
						disabled={!dirty || !canSave || !!pending}
						label={saveLabel}
						hint={dirty && !canSave ? hint : undefined}
						onKeep={() => setConfirming(false)}
						onDiscard={onClose}
					/>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/**
 * Save, pinned to the foot of the sheet where the thumb already is, and where it stays in reach while the
 * keyboard is up. The sheet's bottom padding is pulled back under it (margin for the flow, a negative
 * `bottom` because sticky stops at the scroller's padding edge), so it sits flush on the edge.
 */
function SaveBar({
	confirming,
	disabled,
	label,
	hint,
	onKeep,
	onDiscard,
}: {
	confirming: boolean;
	disabled: boolean;
	label: string;
	hint?: string;
	onKeep: () => void;
	onDiscard: () => void;
}) {
	return (
		<div className="sticky -bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-10 -mx-5 -mb-[max(1.25rem,env(safe-area-inset-bottom))] border-border border-t bg-card px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
			{confirming ? (
				<div
					role="alertdialog"
					aria-label="Unsaved changes"
					className="fade-in-0 slide-in-from-bottom-1 flex animate-in flex-col gap-2.5 duration-150"
				>
					<p className="text-center text-sm">
						You have unsaved changes. Discard them?
					</p>
					<div className="flex gap-2">
						<Button
							type="button"
							variant="outline"
							onClick={onKeep}
							className="h-11 flex-1 rounded-xl md:h-9"
							autoFocus
						>
							Keep editing
						</Button>
						<Button
							type="button"
							variant="destructive"
							onClick={onDiscard}
							className="h-11 flex-1 rounded-xl md:h-9"
						>
							Discard
						</Button>
					</div>
				</div>
			) : (
				<div className="flex flex-col gap-1.5">
					{hint && (
						<p className="text-center text-muted-foreground text-xs">{hint}</p>
					)}
					<Button
						type="submit"
						disabled={disabled}
						className="h-12 w-full rounded-xl font-semibold text-base md:h-10 md:text-sm"
					>
						<Check className="size-4" /> {label}
					</Button>
				</div>
			)}
		</div>
	);
}

// ── hero ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The top of the sheet: monogram, the name (an input that looks like a title), the headline figure and one
 * line of context under it. The name is always editable in place: there is no separate edit mode to enter.
 */
export function Hero({
	name,
	onName,
	color,
	onMonogram,
	placeholder,
	autoFocus,
	figure,
	caption,
}: {
	name: string;
	onName: (v: string) => void;
	color?: string | null;
	/** tapping the monogram opens the colour row; absent = the colour can't be picked */
	onMonogram?: () => void;
	placeholder: string;
	autoFocus?: boolean;
	figure?: ReactNode;
	caption?: ReactNode;
}) {
	return (
		<div className="flex flex-col items-center gap-1 text-center">
			{onMonogram ? (
				<button
					type="button"
					onClick={onMonogram}
					aria-label="Change colour"
					className="pressable cursor-pointer rounded-2xl"
				>
					<Monogram name={name} color={color} size="lg" />
				</button>
			) : (
				<Monogram name={name} color={color} size="lg" />
			)}
			<input
				value={name}
				onChange={(e) => onName(e.target.value)}
				placeholder={placeholder}
				aria-label="Name"
				// biome-ignore lint/a11y/noAutofocus: a new item's first job is its name
				autoFocus={autoFocus}
				enterKeyHint="done"
				maxLength={80}
				className="mt-1.5 w-full rounded-lg bg-transparent px-2 py-0.5 text-center font-display font-medium text-2xl tracking-tight outline-none transition-colors placeholder:text-muted-foreground/60 hover:bg-secondary/40 focus:bg-secondary/50"
			/>
			{figure && (
				<div className="tnum font-display font-medium text-[2rem] leading-tight">
					{figure}
				</div>
			)}
			{caption && (
				<p className="text-pretty text-muted-foreground text-sm">{caption}</p>
			)}
		</div>
	);
}

/** Three small figures side by side under the hero: the derived numbers worth a glance. */
export function Stats({
	items,
}: {
	items: { label: string; value: ReactNode; color?: string }[];
}) {
	return (
		<div className="flex divide-x divide-border rounded-2xl bg-secondary/60">
			{items.map((s) => (
				<div key={s.label} className="min-w-0 flex-1 px-2 py-2.5 text-center">
					<p className="text-muted-foreground text-xs">{s.label}</p>
					<p
						className="tnum truncate font-semibold text-sm"
						style={s.color ? { color: s.color } : undefined}
					>
						{s.value}
					</p>
				</div>
			))}
		</div>
	);
}

// ── rows ──────────────────────────────────────────────────────────────────────────────────────────────
/** A rounded card of rows with hairlines between them. */
export function Group({
	title,
	children,
}: {
	title?: string;
	children: ReactNode;
}) {
	return (
		<section className="flex flex-col gap-1.5">
			{title && <h3 className="px-3 text-muted-foreground text-xs">{title}</h3>}
			<div className="flex flex-col divide-y divide-border overflow-hidden rounded-2xl bg-secondary/60">
				{children}
			</div>
		</section>
	);
}

const ROW =
	"flex min-h-13 w-full items-center gap-3 px-3.5 text-left text-[0.9375rem] md:min-h-11 md:text-sm";

/**
 * `label … value ›`, which opens its editor underneath when tapped. `open` is owned by the sheet, so opening
 * one row closes whichever was open: one editor on screen at a time.
 */
export function Row({
	label,
	value,
	placeholder,
	open,
	onToggle,
	accent,
	children,
}: {
	label: string;
	value?: ReactNode;
	/** shown, muted, when there is no value */
	placeholder?: string;
	open: boolean;
	onToggle: () => void;
	accent: string;
	/** the editor */
	children: ReactNode;
}) {
	const id = useId();
	const empty = value == null || value === "";
	return (
		<div>
			<button
				type="button"
				onClick={onToggle}
				aria-expanded={open}
				aria-controls={id}
				className={cn(
					ROW,
					"cursor-pointer transition-colors hover:bg-secondary active:bg-secondary",
				)}
			>
				<span className="shrink-0">{label}</span>
				<span
					className={cn(
						"tnum min-w-0 flex-1 truncate text-right",
						empty && "text-muted-foreground/70",
						!empty && !open && "text-muted-foreground",
					)}
					style={open && !empty ? { color: accent } : undefined}
				>
					{empty ? placeholder : value}
				</span>
				<ChevronRight
					className={cn(
						"size-4 shrink-0 text-muted-foreground/60 transition-transform duration-200",
						open && "rotate-90",
					)}
				/>
			</button>
			{open && (
				<div
					id={id}
					className="fade-in-0 slide-in-from-top-1 flex animate-in flex-col gap-3 px-3.5 pt-1 pb-3.5 duration-200"
				>
					{children}
				</div>
			)}
		</div>
	);
}

/** A row whose value is a free-text field, typed straight into the row. */
export function InputRow({
	label,
	value,
	onChange,
	placeholder,
	suffix,
	inputMode,
	maxLength,
	invalid,
}: {
	label: string;
	value: string;
	onChange: (v: string) => void;
	placeholder?: string;
	/** a unit after the field, e.g. "%" */
	suffix?: string;
	inputMode?: "text" | "decimal";
	maxLength?: number;
	invalid?: boolean;
}) {
	const id = useId();
	return (
		<label htmlFor={id} className={cn(ROW, "cursor-text")}>
			<span className="shrink-0">{label}</span>
			<input
				id={id}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				placeholder={placeholder}
				inputMode={inputMode}
				maxLength={maxLength}
				aria-invalid={invalid || undefined}
				enterKeyHint="done"
				className="tnum min-w-0 flex-1 bg-transparent text-right text-muted-foreground outline-none placeholder:text-muted-foreground/60 focus:text-foreground aria-invalid:text-destructive"
			/>
			{suffix && <span className="-ml-2 text-muted-foreground">{suffix}</span>}
		</label>
	);
}

/** A row whose value is a choice from a list: the app's Select, dressed as the row's value. */
export function SelectRow({
	label,
	value,
	onChange,
	options,
}: {
	label: string;
	value: string;
	onChange: (v: string) => void;
	options: { value: string; label: string }[];
}) {
	return (
		<div className={cn(ROW, "pr-2")}>
			<span className="shrink-0">{label}</span>
			<Select
				value={value}
				onValueChange={onChange}
				options={options}
				sheetTitle={label}
				aria-label={label}
				className="ml-auto h-9 touch:h-11 w-auto max-w-[65%] justify-end gap-1 border-0 bg-transparent px-1.5 touch:px-1.5 text-[0.9375rem] text-muted-foreground touch:text-[0.9375rem] hover:text-foreground md:text-sm dark:bg-transparent"
			/>
		</div>
	);
}

/** A row with an on/off switch. `note` explains a switch that is on but can't do anything yet. */
export function SwitchRow({
	label,
	checked,
	onChange,
	disabled,
	note,
	accent,
}: {
	label: string;
	checked: boolean;
	onChange: (v: boolean) => void;
	disabled?: boolean;
	note?: string;
	accent: string;
}) {
	const on = checked && !disabled;
	return (
		<button
			type="button"
			role="switch"
			aria-checked={on}
			disabled={disabled}
			onClick={() => {
				haptics.selected();
				onChange(!checked);
			}}
			className={cn(
				ROW,
				"cursor-pointer py-2 transition-colors hover:bg-secondary disabled:cursor-not-allowed",
			)}
		>
			<span className="min-w-0 flex-1">
				<span className={cn("block", disabled && "text-muted-foreground")}>
					{label}
				</span>
				{note && (
					<span className="block text-muted-foreground text-xs">{note}</span>
				)}
			</span>
			<span
				aria-hidden="true"
				className="relative h-7 w-12 shrink-0 rounded-full bg-muted-foreground/30 transition-colors md:h-6 md:w-10"
				style={on ? { background: accent } : undefined}
			>
				<span
					className={cn(
						"absolute top-0.5 left-0.5 size-6 rounded-full bg-white shadow transition-transform duration-200 md:size-5",
						on && "translate-x-5 md:translate-x-4",
					)}
				/>
			</span>
		</button>
	);
}

// ── editors that go inside a Row ──────────────────────────────────────────────────────────────────────
/** A segmented control: a handful of mutually exclusive choices, all visible. */
export function Segmented<T extends string>({
	value,
	onChange,
	options,
	accent,
	label,
}: {
	value: T;
	onChange: (v: T) => void;
	options: { value: T; label: string }[];
	accent: string;
	label: string;
}) {
	return (
		<fieldset
			aria-label={label}
			className="grid min-w-0 gap-1 rounded-xl bg-background/60 p-1"
			style={{
				gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
			}}
		>
			{options.map((o) => {
				const on = o.value === value;
				return (
					<button
						key={o.value}
						type="button"
						aria-pressed={on}
						onClick={() => {
							if (!on) haptics.selected();
							onChange(o.value);
						}}
						className={cn(
							"min-h-11 cursor-pointer rounded-lg px-1 text-sm transition-colors md:min-h-8",
							on
								? `font-semibold ${ON_ACCENT}`
								: "text-muted-foreground hover:text-foreground",
						)}
						style={on ? { background: accent } : undefined}
					>
						{o.label}
					</button>
				);
			})}
		</fieldset>
	);
}

/**
 * Quick picks for a free-text field: what's been used before, as chips, with the field itself for anything
 * new. Tapping a chip fills the field; tapping the chip that is already in it empties it.
 */
export function Chips({
	value,
	onChange,
	options,
	accent,
}: {
	value: string;
	onChange: (v: string) => void;
	options: { value: string; hint?: string }[];
	accent: string;
}) {
	if (options.length === 0) return null;
	return (
		<div className="flex flex-wrap gap-1.5">
			{options.map((o) => {
				const on = o.value.toLowerCase() === value.trim().toLowerCase();
				return (
					<button
						key={o.value}
						type="button"
						aria-pressed={on}
						onClick={() => {
							haptics.selected();
							onChange(on ? "" : o.value);
						}}
						className={cn(
							"min-h-9 cursor-pointer rounded-full border px-3 text-sm transition-colors md:min-h-7 md:text-xs",
							on
								? `border-transparent font-medium ${ON_ACCENT}`
								: "border-border text-muted-foreground hover:bg-secondary hover:text-foreground",
						)}
						style={on ? { background: accent } : undefined}
					>
						{o.value}
						{o.hint && !on && (
							<span className="ml-1 text-muted-foreground/70 text-xs">
								{o.hint}
							</span>
						)}
					</button>
				);
			})}
		</div>
	);
}

/** The colour picker: every swatch, plus Auto to go back to the colour the name deals. */
export function Swatches({
	name,
	value,
	onChange,
}: {
	name: string;
	/** the stored pick, null = auto */
	value: ItemColor | null;
	onChange: (v: ItemColor | null) => void;
}) {
	const auto = itemColor(name);
	const swatch = (key: ItemColor, picked: boolean, aria: string) => (
		<button
			key={key}
			type="button"
			aria-pressed={picked}
			aria-label={aria}
			onClick={() => {
				haptics.selected();
				onChange(key);
			}}
			className="grid size-9 cursor-pointer place-items-center rounded-full transition-transform active:scale-90 md:size-8"
			style={
				{
					background: itemVar(key),
					boxShadow: picked
						? "0 0 0 2px var(--card), 0 0 0 4px var(--foreground)"
						: undefined,
				} as CSSProperties
			}
		>
			{picked && <Check className={`size-4 ${ON_ACCENT}`} />}
		</button>
	);
	return (
		<div className="flex flex-col gap-2.5">
			<fieldset aria-label="Colour" className="flex min-w-0 flex-wrap gap-2.5">
				{ITEM_COLORS.map((k) => swatch(k, value === k, k))}
			</fieldset>
			<button
				type="button"
				aria-pressed={value == null}
				onClick={() => {
					haptics.selected();
					onChange(null);
				}}
				className={cn(
					"flex cursor-pointer items-center gap-2 self-start rounded-full border px-3 py-1.5 text-sm transition-colors md:text-xs",
					value == null
						? "border-foreground/40 text-foreground"
						: "border-border text-muted-foreground hover:bg-secondary",
				)}
			>
				<span
					className="size-3 rounded-full"
					style={{ background: itemVar(auto) }}
				/>
				Auto, from the name
			</button>
		</div>
	);
}

/** A field inside an open row: full width, a touch larger than the desktop default. */
export const FIELD = "h-11 rounded-xl text-base md:h-9 md:text-sm";

/** Digits, one decimal point and a leading minus — what a typed or pasted figure ("1,00,000") is reduced to. */
export function numeric(v: string): string {
	const cleaned = v.replace(/[^\d.-]/g, "");
	const [whole = "", ...rest] = cleaned.split(".");
	const sign = whole.startsWith("-") ? "-" : "";
	const digits = whole.replace(/-/g, "");
	return `${sign}${digits}${rest.length ? `.${rest.join("")}` : ""}`;
}

/** Today as YYYY-MM-DD (client clock). */
export const todayISO = () => new Date().toISOString().slice(0, 10);
