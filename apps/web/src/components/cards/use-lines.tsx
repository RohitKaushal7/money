import { EVERYTHING_ELSE } from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Input } from "@money/ui/components/input";
import { Plus, Star, Trash2 } from "lucide-react";
import { useState } from "react";
import { FIELD } from "@/components/plan/item-sheet";
import { suggestWords, takeWord, type UseRow } from "@/lib/cards";
import { haptics } from "@/lib/haptics";

/**
 * What a card is good for, or earns nothing on: one line per thing, one open for editing at a time. The words are
 * the owner's own, so the ones used on other cards are offered first, or the same thing ends up as "fuel" on one
 * card and "petrol" on another and a search finds half the answer.
 */
export function UseLines({
	title,
	kind,
	rows,
	known,
	onChange,
}: {
	title: string;
	kind: UseRow["kind"];
	/** every line of the card; this shows the ones of its kind */
	rows: UseRow[];
	known: string[];
	onChange: (rows: UseRow[]) => void;
}) {
	const [open, setOpen] = useState<string | null>(null);
	const mine = rows.filter((r) => r.kind === kind);
	const set = (key: string, change: Partial<UseRow>) =>
		onChange(rows.map((r) => (r.key === key ? { ...r, ...change } : r)));
	const add = () => {
		const key = crypto.randomUUID();
		onChange([
			...rows,
			{ key, words: "", kind, gets: "", condition: "", starred: false },
		]);
		setOpen(key);
	};
	return (
		<section className="flex flex-col gap-1.5">
			<h3 className="px-3 text-muted-foreground text-xs">{title}</h3>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: only catches Enter from the fields inside */}
			<div
				className="flex flex-col divide-y divide-border overflow-hidden rounded-2xl bg-secondary/60"
				// Enter finishes the line being typed. Left alone it would save the whole card half filled in.
				onKeyDown={(e) => {
					if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement))
						return;
					e.preventDefault();
					setOpen(null);
				}}
			>
				{mine.map((r) =>
					open === r.key ? (
						<Editor
							key={r.key}
							row={r}
							known={known}
							onChange={(change) => set(r.key, change)}
							onDone={() => setOpen(null)}
							onRemove={() => {
								onChange(rows.filter((x) => x.key !== r.key));
								setOpen(null);
							}}
						/>
					) : (
						<button
							key={r.key}
							type="button"
							onClick={() => setOpen(r.key)}
							className="flex min-h-13 w-full cursor-pointer items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-secondary md:min-h-11"
						>
							{r.starred && kind === "good" && (
								<Star
									className="size-3.5 shrink-0 fill-current text-[var(--covered)]"
									aria-label="Your pick"
								/>
							)}
							<span className="min-w-0 flex-1 text-[0.9375rem] md:text-sm">
								<span className="block break-words">
									{r.words.replace(/[,\s]+$/, "") || (
										<span className="text-muted-foreground">On what?</span>
									)}
								</span>
								{(r.gets || r.condition) && (
									<span className="block break-words text-muted-foreground text-xs">
										{[r.gets, r.condition].filter(Boolean).join(" · ")}
									</span>
								)}
							</span>
						</button>
					),
				)}
				<button
					type="button"
					onClick={add}
					className="flex min-h-13 w-full cursor-pointer items-center gap-2 px-3.5 text-left text-[0.9375rem] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground md:min-h-11 md:text-sm"
				>
					<Plus className="size-4" />
					{mine.length > 0
						? "Add another"
						: kind === "good"
							? "Add what it's good for"
							: "Add what it earns nothing on"}
				</button>
			</div>
		</section>
	);
}

function Editor({
	row,
	known,
	onChange,
	onDone,
	onRemove,
}: {
	row: UseRow;
	known: string[];
	onChange: (change: Partial<UseRow>) => void;
	onDone: () => void;
	onRemove: () => void;
}) {
	const good = row.kind === "good";
	const offers = suggestWords(
		row.words,
		good ? [...known, EVERYTHING_ELSE] : known,
	);
	return (
		<div className="flex flex-col gap-2.5 px-3.5 py-3">
			<Input
				value={row.words}
				onChange={(e) => onChange({ words: e.target.value })}
				placeholder={
					good ? "On what? swiggy, instamart" : "On what? rent, wallet"
				}
				aria-label="On what, separated by commas"
				autoFocus
				autoCapitalize="none"
				enterKeyHint="done"
				className={FIELD}
			/>
			{offers.length > 0 && (
				<div className="flex flex-wrap gap-1.5">
					{offers.map((w) => (
						<button
							key={w}
							type="button"
							// mousedown would blur the field, and close a phone's keyboard, before the tap lands
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => onChange({ words: takeWord(row.words, w) })}
							className="min-h-9 cursor-pointer rounded-full border border-border px-3 text-muted-foreground text-sm transition-colors hover:bg-secondary hover:text-foreground md:min-h-7 md:text-xs"
						>
							{w}
						</button>
					))}
				</div>
			)}
			<div className="flex gap-2 max-md:flex-col">
				<Input
					value={row.gets}
					onChange={(e) => onChange({ gets: e.target.value })}
					placeholder={good ? "What you get: 10% off" : "Why, if you know"}
					aria-label={good ? "What you get" : "Why"}
					maxLength={80}
					enterKeyHint="done"
					className={FIELD}
				/>
				{good && (
					<Input
						value={row.condition}
						onChange={(e) => onChange({ condition: e.target.value })}
						placeholder="The catch: once a month"
						aria-label="Limit or condition"
						maxLength={160}
						enterKeyHint="done"
						className={FIELD}
					/>
				)}
			</div>
			<div className="flex items-center gap-1">
				{good && (
					<Button
						type="button"
						variant="ghost"
						aria-pressed={row.starred}
						onClick={() => {
							haptics.selected();
							onChange({ starred: !row.starred });
						}}
						className="h-11 rounded-xl px-2.5 md:h-9"
					>
						<Star
							className={`size-4 ${row.starred ? "fill-current text-[var(--covered)]" : "text-muted-foreground"}`}
						/>
						{row.starred ? "My pick" : "Make it my pick"}
					</Button>
				)}
				<span className="flex-1" />
				<Button
					type="button"
					variant="ghost"
					onClick={onRemove}
					aria-label="Remove this line"
					className="size-11 rounded-xl p-0 text-muted-foreground md:size-9"
				>
					<Trash2 className="size-4" />
				</Button>
				<Button
					type="button"
					variant="outline"
					onClick={onDone}
					className="h-11 rounded-xl md:h-9"
				>
					Done
				</Button>
			</div>
		</div>
	);
}
