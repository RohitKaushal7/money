import type { Investment, OfficialPayer } from "@money/shared";
import { Button } from "@money/ui/components/button";
import { TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useMoney } from "@/lib/currency";
import { payerTitle } from "@/lib/official-view";

const CATEGORY = {
	salary: "salary",
	deposit: "deposit interest",
	interest: "interest",
	savings: "savings interest",
	trust: "from a trust",
	business_trust: "business trust",
	dividend: "dividend",
	commission: "commission",
	other: "other",
	tcs: "tax collected",
} as const;

/** One payer: what they reported, and beneath it whatever there is to do about it. */
export function PayerRow({
	p,
	holdings,
	children,
}: {
	p: OfficialPayer;
	/** names of the holdings it is or may be */
	holdings: string[];
	children?: ReactNode;
}) {
	const { fmt } = useMoney();
	const kinds = p.income.map((i) => i.label ?? CATEGORY[i.category]);
	const facts = [
		kinds.length > 0 && p.status === "not_compared"
			? [...new Set(kinds)].join(", ")
			: null,
		holdings.length > 0 ? holdings.join(", ") : null,
		p.income.some((i) => i.twice) ? "reported twice, counted once" : null,
	].filter(Boolean);
	return (
		<li className="flex flex-col gap-2 border-border border-b py-2.5 last:border-b-0">
			<div className="flex items-start justify-between gap-3">
				<span className="min-w-0">
					<span className="block break-words text-sm">
						{payerTitle(p.payer)}
					</span>
					{facts.length > 0 && (
						<span className="block text-muted-foreground text-xs">
							{facts.join(" · ")}
						</span>
					)}
					{p.expected !== null && p.expected > 0 && (
						<span
							className={`flex items-start gap-1 text-xs ${p.worthACheck ? "text-[var(--uncovered)]" : "text-muted-foreground"}`}
						>
							{p.worthACheck && (
								<TriangleAlert className="mt-0.5 size-3 shrink-0" />
							)}
							about {fmt(Math.round(p.expected))} at today's rate for the same
							months
						</span>
					)}
				</span>
				<span className="tnum shrink-0 text-right text-sm">
					{fmt(p.amount)}
					{p.tds > 0 && (
						<span className="block text-muted-foreground text-xs">
							{fmt(p.tds)} deducted
						</span>
					)}
				</span>
			</div>
			{children}
		</li>
	);
}

/** Which of the person's holdings a payer is: any number of them, since one lender can be behind two bonds. */
export function LinkPicker({
	holdings,
	chosen,
	busy,
	onSave,
	onCancel,
}: {
	holdings: Investment[];
	chosen: string[];
	busy: boolean;
	onSave: (ids: number[]) => void;
	onCancel: () => void;
}) {
	const [picked, setPicked] = useState(new Set(chosen));
	return (
		<div className="flex flex-col gap-3 rounded-xl bg-secondary/60 p-3">
			{holdings.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					There are no holdings in this name to link.
				</p>
			) : (
				<div className="flex flex-wrap gap-1.5">
					{holdings.map((h) => {
						const on = picked.has(h.id);
						return (
							<button
								key={h.id}
								type="button"
								aria-pressed={on}
								onClick={() =>
									setPicked((s) => {
										const next = new Set(s);
										if (on) next.delete(h.id);
										else next.add(h.id);
										return next;
									})
								}
								className={`min-h-10 cursor-pointer rounded-full border px-3 text-left text-sm transition-colors md:min-h-8 md:text-xs ${on ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
							>
								{h.name}
							</button>
						);
					})}
				</div>
			)}
			<div className="flex justify-end gap-2">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="max-md:min-h-11"
					onClick={onCancel}
				>
					Cancel
				</Button>
				<Button
					type="button"
					size="sm"
					className="max-md:min-h-11"
					disabled={busy || (picked.size === 0 && chosen.length === 0)}
					onClick={() => onSave([...picked].map(Number))}
				>
					{picked.size === 0 && chosen.length > 0 ? "Unlink" : "Link"}
				</Button>
			</div>
		</div>
	);
}
