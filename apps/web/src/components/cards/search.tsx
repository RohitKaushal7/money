import {
	type CardHit,
	EVERYTHING_ELSE,
	findCards,
	searchWords,
} from "@money/shared";
import { Input } from "@money/ui/components/input";
import { Search, Star, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Monogram } from "@/components/plan/item-sheet";
import { type CardView, lineText, shortDate } from "@/lib/cards";
import { useIsDesktop } from "@/lib/media";
import { CARD_ROW, Tag } from "./parts";

/**
 * "What are you paying for?" The answer comes from the owner's own lines, in the browser, as they type. A card
 * they haven't said anything about is kept well apart from one they know earns nothing.
 */
export function CardSearch({
	cards,
	query,
	onQuery,
	onOpen,
}: {
	cards: CardView[];
	query: string;
	onQuery: (q: string) => void;
	onOpen: (id: string) => void;
}) {
	const desktop = useIsDesktop();
	const [text, setText] = useState(query);
	// The box is what is being typed; the link follows it. A query from elsewhere (back, a link) wins over the box.
	const sent = useRef(query);
	useEffect(() => {
		if (query !== sent.current) {
			sent.current = query;
			setText(query);
		}
	}, [query]);
	const search = (q: string) => {
		setText(q);
		sent.current = q.trim();
		onQuery(q.trim());
	};

	return (
		<section className="flex flex-col gap-3" aria-label="Which card to use">
			<div className="relative">
				<Search className="pointer-events-none absolute top-1/2 left-3.5 size-4.5 -translate-y-1/2 text-muted-foreground" />
				<Input
					type="text"
					value={text}
					onChange={(e) => search(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Escape") search("");
						else if (e.key === "Enter") e.currentTarget.blur();
					}}
					placeholder="What are you paying for?"
					aria-label="What are you paying for?"
					enterKeyHint="search"
					autoComplete="off"
					maxLength={80}
					// On a phone the keyboard would cover the page before it was read.
					autoFocus={desktop}
					className="h-12 rounded-xl pr-11 touch:pr-11 pl-10.5 touch:pl-10.5 text-base md:h-11 md:text-base"
				/>
				{text && (
					<button
						type="button"
						onClick={() => search("")}
						aria-label="Clear"
						className="absolute top-1/2 right-1 grid size-10 -translate-y-1/2 cursor-pointer place-items-center text-muted-foreground hover:text-foreground"
					>
						<X className="size-4" />
					</button>
				)}
			</div>
			<Words words={searchWords(cards)} active={text} onPick={search} />
			{text.trim() && (
				<Results query={text.trim()} cards={cards} onOpen={onOpen} />
			)}
		</section>
	);
}

/** Every word there is an answer for, one line of them until asked for more. */
function Words({
	words,
	active,
	onPick,
}: {
	words: string[];
	active: string;
	onPick: (w: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const [overflows, setOverflows] = useState(false);
	const box = useRef<HTMLDivElement>(null);
	const count = words.length;
	// biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the words change
	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 4);
		const watch = new ResizeObserver(measure);
		watch.observe(el);
		measure();
		return () => watch.disconnect();
	}, [count]);
	if (count === 0) return null;
	return (
		<div className="flex items-start gap-2">
			<div
				ref={box}
				className={`flex min-w-0 flex-1 flex-wrap gap-1.5 ${open ? "" : "h-10 overflow-hidden md:h-8"}`}
			>
				{words.map((w) => {
					const on = w === active.trim().toLowerCase();
					return (
						<button
							key={w}
							type="button"
							aria-pressed={on}
							onClick={() => onPick(on ? "" : w)}
							className={`min-h-10 cursor-pointer rounded-full border px-3 text-sm transition-colors md:min-h-8 ${on ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
						>
							{w}
						</button>
					);
				})}
			</div>
			{(overflows || open) && (
				<button
					type="button"
					onClick={() => setOpen((o) => !o)}
					className="min-h-10 shrink-0 cursor-pointer px-1 text-muted-foreground text-sm underline-offset-4 hover:underline md:min-h-8"
				>
					{open ? "less" : "more"}
				</button>
			)}
		</div>
	);
}

function Results({
	query,
	cards,
	onOpen,
}: {
	query: string;
	cards: CardView[];
	onOpen: (id: string) => void;
}) {
	const r = findCards(query, cards);
	const byId = new Map(cards.map((c) => [c.id, c]));
	const group = (title: string, hits: CardHit[], icon?: ReactNode) =>
		hits.length > 0 && (
			<div className="flex flex-col">
				<h3 className="flex items-center gap-1.5 text-muted-foreground text-xs">
					{icon}
					{title}
				</h3>
				<ul>
					{hits.map((hit) => {
						const card = byId.get(hit.cardId);
						return (
							card && (
								<Result key={card.id} hit={hit} card={card} onOpen={onOpen} />
							)
						);
					})}
				</ul>
			</div>
		);
	const cautioned = r.notNoted.filter((h) => h.bad.length > 0);
	const silent = r.notNoted.filter((h) => h.bad.length === 0);
	const nothingNoted =
		r.pick.length +
			r.good.length +
			r.fallback.length +
			r.nothing.length +
			cautioned.length ===
		0;
	return (
		<div
			className="flex flex-col gap-4 rounded-2xl border border-border bg-card px-4 py-4"
			aria-live="polite"
		>
			{nothingNoted && cards.some((c) => !c.closedOn) && (
				<p className="text-sm">
					You haven't noted which card to use for “{query}”.
				</p>
			)}
			{group(
				"Your pick",
				r.pick,
				<Star className="size-3.5 fill-current text-[var(--covered)]" />,
			)}
			{group("Also good", r.good)}
			{group("For everything else", r.fallback)}
			{group("Earns nothing", r.nothing)}
			{group("Not noted, but careful", cautioned)}
			{silent.length > 0 && (
				<div className="flex flex-col gap-1">
					<h3 className="text-muted-foreground text-xs">Not noted</h3>
					<p className="text-sm leading-relaxed">
						{silent.map((hit, i) => (
							<span key={hit.cardId}>
								{i > 0 && ", "}
								<button
									type="button"
									onClick={() => onOpen(hit.cardId)}
									className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
								>
									{byId.get(hit.cardId)?.name}
								</button>
							</span>
						))}
					</p>
				</div>
			)}
		</div>
	);
}

function Result({
	hit,
	card,
	onOpen,
}: {
	hit: CardHit;
	card: CardView;
	onOpen: (id: string) => void;
}) {
	return (
		<li className="border-border border-b last:border-b-0">
			<button
				type="button"
				onClick={() => onOpen(card.id)}
				className={CARD_ROW}
			>
				<Monogram name={card.name} size="sm" />
				<span className="min-w-0 flex-1">
					<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
						<span className="font-medium text-sm">{card.name}</span>
						{card.verdict === "close" && <Tag>closing</Tag>}
					</span>
					{hit.good.map((use, i) => (
						<span key={i} className="block text-sm">
							{!use.words.includes(EVERYTHING_ELSE) && (
								<span className="text-muted-foreground">
									{use.words.join(", ")}
									{lineText(use) && ": "}
								</span>
							)}
							{lineText(use)}
						</span>
					))}
					{hit.bad.map((b, i) => (
						<span
							key={i}
							className="flex items-start gap-1.5 text-muted-foreground text-xs"
						>
							<TriangleAlert className="mt-0.5 size-3 shrink-0" />
							<span>
								earns nothing on {b.phrase}
								{lineText(b.use) && `: ${lineText(b.use)}`}
							</span>
						</span>
					))}
				</span>
				{hit.good.length > 0 && card.dates.payBy && (
					<span className="tnum shrink-0 pt-0.5 text-right text-muted-foreground text-xs">
						pay by {shortDate(card.dates.payBy)}
					</span>
				)}
			</button>
		</li>
	);
}
