import type { CardReview } from "@money/shared";
import { Monogram } from "@/components/plan/item-sheet";
import { type CardView, reviewText } from "@/lib/cards";
import { useMoney } from "@/lib/currency";
import { CARD_ROW, Section } from "./parts";

/** Cards that cost money unused, renew soon or are marked to close. Gone when there are none. */
export function WorthALook({
	review,
	cards,
	today,
	onOpen,
}: {
	review: CardReview[];
	cards: CardView[];
	today: string;
	onOpen: (id: string) => void;
}) {
	const { fmt } = useMoney();
	const rows = review.flatMap((r) => {
		const card = cards.find((c) => c.id === r.cardId);
		return card ? [{ card, ...reviewText(card, r, today, fmt) }] : [];
	});
	if (rows.length === 0) return null;
	const affectsScore = rows.some(
		({ card }) =>
			card.verdict !== "keep" &&
			(card.oldest || card.limitEffect.kind === "last"),
	);
	return (
		<Section title="Worth a look">
			<ul className="flex flex-col">
				{rows.map(({ card, headline, details }) => (
					<li key={card.id} className="border-border border-b last:border-b-0">
						<button
							type="button"
							onClick={() => onOpen(card.id)}
							className={CARD_ROW}
						>
							<Monogram name={card.name} size="sm" />
							<span className="min-w-0 flex-1">
								<span className="flex flex-wrap justify-between gap-x-3">
									<span className="font-medium text-sm">{card.name}</span>
									<span className="tnum text-sm">{headline}</span>
								</span>
								<span className="flex flex-col text-muted-foreground text-xs leading-relaxed">
									{details.map((d) => (
										<span key={d}>{d}</span>
									))}
								</span>
							</span>
						</button>
					</li>
				))}
			</ul>
			{affectsScore && (
				<p className="text-muted-foreground text-xs">
					Closing your last card at a bank, or your oldest card, can affect your
					credit score.
				</p>
			)}
		</Section>
	);
}
