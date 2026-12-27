import { Button } from "@money/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useCallback } from "react";
import { BankList, ClosedCards } from "@/components/cards/bank-list";
import { CardSheet } from "@/components/cards/card-sheet";
import { CardSearch } from "@/components/cards/search";
import { WorthALook } from "@/components/cards/worth-a-look";
import { useItemSheet } from "@/components/plan/use-item-sheet";
import { orpc } from "@/utils/orpc";

/** A search value that arrives as text, or as a number when the router reads `?card=12` as one. */
const param = (v: unknown): string | undefined =>
	(typeof v === "string" && v !== "") || typeof v === "number"
		? String(v)
		: undefined;

export const Route = createFileRoute("/_auth/cards")({
	// `?card=<id>` comes from reminders and opens that card; `?q=<words>` is a search worth keeping as a link.
	validateSearch: (
		search: Record<string, unknown>,
	): { q?: string; card?: string } => ({
		q: param(search.q),
		card: param(search.card),
	}),
	component: CardsPage,
});

function CardsPage() {
	const { q, card } = Route.useSearch();
	const navigate = Route.useNavigate();
	const view = useQuery(orpc.cards.list.queryOptions());
	const clearLink = useCallback(() => {
		navigate({
			search: (prev) => ({ ...prev, card: undefined }),
			replace: true,
		});
	}, [navigate]);
	const linked = view.data?.cards.find((c) => c.id === card)?.id;
	const sheet = useItemSheet(linked, clearLink);

	const data = view.data;
	const editing = data?.cards.find((c) => c.id === sheet.id);
	return (
		<main className="h-full overflow-y-auto">
			<div className="mx-auto flex max-w-3xl flex-col gap-9 px-4 pt-6 pb-10 max-md:gap-8 sm:px-8 sm:py-14">
				<header className="flex items-end justify-between gap-3">
					<div className="flex flex-col gap-1">
						<h1 className="font-display font-medium text-3xl tracking-tight">
							Cards
						</h1>
						<p className="text-muted-foreground max-md:text-sm">
							Which one to use, and which to keep.
						</p>
					</div>
					{data && data.cards.length > 0 && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="max-md:min-h-11"
							onClick={() => sheet.show(null)}
						>
							<Plus className="size-3.5" /> Add card
						</Button>
					)}
				</header>
				{view.isError && !data && (
					<div className="flex flex-col items-start gap-3">
						<p role="alert" className="text-sm">
							Your cards couldn't be loaded: {view.error.message}
						</p>
						<Button
							type="button"
							variant="outline"
							onClick={() => view.refetch()}
						>
							Try again
						</Button>
					</div>
				)}
				{view.isPending && (
					<p className="text-muted-foreground text-sm">Loading…</p>
				)}
				{data?.cards.length === 0 && (
					<div className="flex flex-col items-start gap-4 rounded-2xl border border-border border-dashed px-5 py-6">
						<p className="text-pretty text-sm">
							Add your first card to see which one to use, when bills are due
							and what each costs.
						</p>
						<Button type="button" onClick={() => sheet.show(null)}>
							<Plus className="size-4" /> Add a card
						</Button>
					</div>
				)}
				{data && data.cards.length > 0 && (
					<>
						<CardSearch
							cards={data.cards}
							query={q ?? ""}
							onQuery={(next) =>
								navigate({
									search: (prev) => ({ ...prev, q: next || undefined }),
									replace: true,
								})
							}
							onOpen={sheet.show}
						/>
						<WorthALook
							review={data.review}
							cards={data.cards}
							today={data.today}
							onOpen={sheet.show}
						/>
						<BankList
							banks={data.banks}
							cards={data.cards}
							limits={data.limits}
							onOpen={sheet.show}
						/>
						<ClosedCards cards={data.cards} onOpen={sheet.show} />
					</>
				)}
			</div>
			{data && (sheet.id === null || editing) && (
				<CardSheet
					key={sheet.key}
					open={sheet.open}
					initial={editing}
					banks={data.banks}
					cards={data.cards}
					today={data.today}
					onClose={sheet.close}
				/>
			)}
		</main>
	);
}
