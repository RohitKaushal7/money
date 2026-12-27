import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { orpc } from "@/utils/orpc";

export const Route = createFileRoute("/_auth/cards")({
	component: CardsPage,
});

function CardsPage() {
	const cards = useQuery(orpc.cards.list.queryOptions()).data?.cards ?? [];
	return (
		<main className="h-full overflow-y-auto">
			<div className="mx-auto max-w-5xl px-4 pt-6 pb-10 sm:px-8 sm:py-14">
				<h1 className="font-display font-medium text-3xl tracking-tight">
					Cards
				</h1>
				<ul>
					{cards.map((c) => (
						<li key={c.id}>{c.name}</li>
					))}
				</ul>
			</div>
		</main>
	);
}
