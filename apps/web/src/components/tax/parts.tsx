import type { ForecastHolding } from "@money/shared";
import { formatDate } from "@money/shared";
import { Select } from "@money/ui/components/select";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Monogram } from "@/components/plan/item-sheet";
import { useMoney } from "@/lib/currency";

/** One holding: what it earns a year on the left, what that costs in tax on the right. Opens its editor. */
export function HoldingRow({
	h,
	note,
	onOpen,
}: {
	h: ForecastHolding;
	/** anything the row should say beside the income */
	note?: ReactNode;
	onOpen: () => void;
}) {
	const { fmt } = useMoney();
	const details = [
		h.yearlyIncome !== null ? `${fmt(h.yearlyIncome)} a year` : fmt(h.value),
		h.status === "matured"
			? "Matured"
			: h.maturityDate
				? `matures ${formatDate(h.maturityDate)}`
				: null,
		h.status === "inactive" ? "Switched off" : null,
		h.taxFree ? "tax-free" : null,
		note,
	].filter(Boolean);
	return (
		<li className="border-border border-b last:border-b-0">
			<button
				type="button"
				onClick={onOpen}
				aria-label={`Open ${h.name}`}
				className="flex min-h-14 w-full cursor-pointer items-center gap-3 py-2 text-left transition-colors hover:bg-secondary/20 active:bg-secondary/40"
			>
				<Monogram name={h.name} size="sm" />
				<span className="min-w-0 flex-1">
					<span className="block truncate text-sm">{h.name}</span>
					<span className="block text-muted-foreground text-xs">
						{details.map((d, i) => (
							// a phrase wraps whole, so a date is never split across lines
							<span key={i} className="inline-block whitespace-pre">
								{i > 0 && " · "}
								{d}
							</span>
						))}
					</span>
				</span>
				{h.tax !== null && !h.taxFree && (
					<span className="tnum shrink-0 text-sm">
						{fmt(h.tax)}
						<span className="text-muted-foreground text-xs"> tax</span>
					</span>
				)}
				<ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
			</button>
		</li>
	);
}

/** A titled list inside the section. */
export function Block({
	title,
	hint,
	action,
	children,
}: {
	title: string;
	hint?: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1">
			<div className="flex items-center justify-between gap-3">
				<div className="flex min-w-0 flex-col">
					<h3 className="font-medium text-sm">{title}</h3>
					{hint && (
						<span className="text-muted-foreground text-xs">{hint}</span>
					)}
				</div>
				{action}
			</div>
			{children}
		</div>
	);
}

/** Something worth keeping but not worth reading every time. */
export function Fold({
	title,
	open: initial = false,
	children,
}: {
	title: ReactNode;
	open?: boolean;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(initial);
	return (
		<div className="flex flex-col">
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				className="flex min-h-11 cursor-pointer items-center gap-2 text-left text-muted-foreground text-sm hover:text-foreground"
			>
				<ChevronRight
					className={`size-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
				/>
				{title}
			</button>
			{open && <ul className="pl-6">{children}</ul>}
		</div>
	);
}

/** Whose this tab is about: segments while they fit, a list when there are many. */
export function WhoPicker({
	options,
	value,
	onChange,
}: {
	options: { key: string; label: string }[];
	value: string;
	onChange: (key: string) => void;
}) {
	if (options.length < 2) return null;
	if (options.length > 4)
		return (
			<Select
				value={value}
				onValueChange={onChange}
				options={options.map((o) => ({ value: o.key, label: o.label }))}
				aria-label="Whose"
				className="h-9 w-auto min-w-40 self-start max-md:h-11 max-md:w-full"
			/>
		);
	return (
		<fieldset
			aria-label="Whose"
			className="flex min-w-0 self-start rounded-full bg-secondary p-1"
		>
			{options.map((o) => (
				<button
					key={o.key}
					type="button"
					aria-pressed={o.key === value}
					onClick={() => onChange(o.key)}
					className={`max-w-40 cursor-pointer truncate rounded-full px-4 text-sm transition-colors max-md:min-h-10 md:min-h-8 ${o.key === value ? "bg-card font-medium shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
				>
					{o.label}
				</button>
			))}
		</fieldset>
	);
}

/** Whose salary and rules the figures rest on, until this year has its own. */
export function BasisNote({
	f,
}: {
	f: {
		fy: string;
		salary: number | null;
		profileFy: string | null;
		rulesFy: string;
	};
}) {
	const parts = [
		f.salary !== null && f.profileFy !== f.fy && `${f.profileFy}'s salary`,
		f.rulesFy !== f.fy && `${f.rulesFy}'s tax rules`,
	].filter(Boolean);
	if (parts.length === 0) return null;
	return (
		<p className="text-muted-foreground text-sm">
			Using {parts.join(" and ")} for now.
		</p>
	);
}

export function AddSalaryLink({ onClick }: { onClick: () => void }) {
	return (
		<button
			type="button"
			onClick={onClick}
			className="relative cursor-pointer underline underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3"
		>
			Add your salary
		</button>
	);
}
