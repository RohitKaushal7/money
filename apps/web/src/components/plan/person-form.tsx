import {
	normalizePan,
	PERSON_RELATIONS,
	type Person,
	type PersonRelation,
} from "@money/shared";
import { Button } from "@money/ui/components/button";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { clubbingNote, RELATION_LABEL } from "@/lib/people";
import { orpc } from "@/utils/orpc";
import { InputRow, SelectRow } from "./item-sheet";

const CLUBBED: PersonRelation[] = ["spouse", "minor_child", "sons_wife"];

/**
 * Add or edit a person whose name holdings can be in. A plain block rather than a sheet, so it can open inside the
 * holding sheet as well as on the Tax page. The PAN on file is only ever shown masked, so the field starts empty
 * and leaving it empty keeps what is stored.
 */
export function PersonForm({
	initial,
	onSaved,
	onCancel,
}: {
	initial?: Person;
	onSaved: (p: Person) => void;
	onCancel: () => void;
}) {
	const qc = useQueryClient();
	const [name, setName] = useState(initial?.name ?? "");
	const [relation, setRelation] = useState<PersonRelation>(
		initial?.relation ?? "parent",
	);
	const [pan, setPan] = useState("");
	const [dropPan, setDropPan] = useState(false);
	const [year, setYear] = useState(
		initial?.birthYear ? String(initial.birthYear) : "",
	);

	const done = (p: Person | null) => {
		qc.invalidateQueries();
		if (p) onSaved(p);
	};
	const add = useMutation({
		...orpc.people.add.mutationOptions(),
		onSuccess: done,
	});
	const update = useMutation({
		...orpc.people.update.mutationOptions(),
		onSuccess: done,
	});
	const error = add.error ?? update.error;
	const pending = add.isPending || update.isPending;

	const thisYear = new Date().getFullYear();
	const yearNum = Number(year);
	const yearOk =
		year === "" ||
		(Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= thisYear);
	const panOk = pan === "" || normalizePan(pan) !== null;
	const hint = !name.trim()
		? "Give them a name."
		: !panOk
			? "A PAN is 5 letters, 4 digits and a letter."
			: !yearOk
				? "That birth year doesn't look right."
				: null;

	const save = () => {
		const common = {
			name: name.trim(),
			relation,
			birthYear: year === "" ? null : yearNum,
			...(pan ? { pan } : dropPan ? { pan: null } : {}),
		};
		if (initial) update.mutate({ id: Number(initial.id), ...common });
		else add.mutate(common);
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: only catches Enter from the fields inside
		<div
			className="flex flex-col gap-2 rounded-2xl border border-border p-2"
			// This sits inside the holding sheet's form, where Enter would save the holding instead.
			onKeyDown={(e) => {
				if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement))
					return;
				e.preventDefault();
				if (hint === null && !pending) save();
			}}
		>
			<div className="flex flex-col divide-y divide-border overflow-hidden rounded-xl bg-secondary/60">
				<InputRow
					label="Name"
					value={name}
					onChange={setName}
					placeholder="Their name"
					maxLength={80}
				/>
				<SelectRow
					label="They are your"
					value={relation}
					onChange={(v) => setRelation(v as PersonRelation)}
					options={PERSON_RELATIONS.map((r) => ({
						value: r,
						label: RELATION_LABEL[r],
					}))}
				/>
				<InputRow
					label="PAN"
					value={pan}
					onChange={(v) => {
						setPan(v.toUpperCase());
						setDropPan(false);
					}}
					placeholder={
						initial?.panMasked && !dropPan ? initial.panMasked : "Optional"
					}
					maxLength={14}
					invalid={!panOk}
				/>
				<InputRow
					label="Birth year"
					value={year}
					onChange={(v) => setYear(v.replace(/\D/g, "").slice(0, 4))}
					placeholder="Optional"
					inputMode="decimal"
					invalid={!yearOk}
				/>
			</div>
			{CLUBBED.includes(relation) && (
				<p className="px-1.5 text-muted-foreground text-xs">
					{clubbingNote(relation)}
				</p>
			)}
			{error && (
				<p role="alert" className="px-1.5 text-destructive text-sm">
					{error.message}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-2">
				{initial?.panMasked && !dropPan && pan === "" && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="max-md:min-h-11"
						onClick={() => setDropPan(true)}
					>
						Remove PAN
					</Button>
				)}
				<span className="min-w-0 flex-1 px-1.5 text-muted-foreground text-xs">
					{name || pan || year ? hint : null}
				</span>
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
					disabled={hint !== null || pending}
					onClick={save}
				>
					{initial ? "Save person" : "Add person"}
				</Button>
			</div>
		</div>
	);
}
