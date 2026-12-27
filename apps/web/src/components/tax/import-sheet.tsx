import type { AisFile, ItrFile } from "@money/shared";
import { Button } from "@money/ui/components/button";
import { Dialog, DialogContent } from "@money/ui/components/dialog";
import { Input } from "@money/ui/components/input";
import { useQueryClient } from "@tanstack/react-query";
import { FileUp } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { FIELD } from "@/components/plan/item-sheet";
import { useMoney } from "@/lib/currency";
import { haptics } from "@/lib/haptics";
import { previewOf, replaces } from "@/lib/official-view";
import { needsPassword, openTaxFile } from "@/lib/open-tax-file";
import { client } from "@/utils/orpc";

type Whose = Awaited<ReturnType<typeof client.taxFiles.whose>>;
type Info = Awaited<ReturnType<typeof client.taxFiles.list>>[number];
interface Opened {
	file: AisFile | ItrFile;
	whose: Whose;
	/** what is there already, for everyone */
	have: Info[];
}

const ME = "me";
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Import an AIS or a return: choose the file, type its password if it has one, see what it would add, save. The file
 * is opened here, on this device; it and its password live only in this component and go when it closes, so mount it
 * fresh each time.
 */
export function ImportSheet({
	open,
	onClose,
	onSaved,
}: {
	open: boolean;
	onClose: () => void;
	/** whose it turned out to be and for which year, to show it */
	onSaved: (saved: { personId: string | null; fy: string }) => void;
}) {
	const { fmt } = useMoney();
	const qc = useQueryClient();
	const picker = useRef<HTMLInputElement>(null);
	const [text, setText] = useState<string | null>(null);
	const [password, setPassword] = useState("");
	const [opened, setOpened] = useState<Opened | null>(null);
	/** a person's id or ME, once the owner has said whose an unknown file is */
	const [said, setSaid] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const read = async (raw: string, secret: string) => {
		setBusy(true);
		setProblem(null);
		try {
			const r = await openTaxFile(raw, secret);
			if (!r.ok) {
				setProblem(r.reason);
				return;
			}
			const [whose, have] = await Promise.all([
				client.taxFiles.whose({ pan: r.file.pan }),
				client.taxFiles.list(),
			]);
			setOpened({ file: r.file, whose, have });
			setPassword("");
			setText(null);
		} catch (e) {
			setProblem(errorText(e));
		} finally {
			setBusy(false);
		}
	};
	const choose = async (file: File | undefined) => {
		if (!file) return;
		setOpened(null);
		setSaid(null);
		setPassword("");
		setProblem(null);
		const raw = await file.text();
		if (needsPassword(raw)) setText(raw);
		else {
			setText(null);
			await read(raw, "");
		}
	};

	const personId = !opened
		? undefined
		: opened.whose.known
			? opened.whose.personId === null
				? null
				: String(opened.whose.personId)
			: said === null
				? undefined
				: said === ME
					? null
					: said;
	const save = async () => {
		if (!opened || personId === undefined) return;
		setBusy(true);
		setProblem(null);
		try {
			await client.taxFiles.save({ file: opened.file, personId });
			haptics.saved();
			toast.success("Imported.");
			onSaved({ personId, fy: opened.file.fy });
			onClose();
		} catch (e) {
			setProblem(errorText(e));
		} finally {
			setBusy(false);
			qc.invalidateQueries();
		}
	};

	const preview = opened && previewOf(opened.file, fmt);
	const old =
		opened && personId !== undefined
			? replaces(
					opened.have.find(
						(f) =>
							f.kind === opened.file.kind &&
							f.fy === opened.file.fy &&
							f.personId === personId,
					),
					opened.file,
				)
			: null;
	const name =
		opened?.whose.known &&
		(opened.whose.personId === null ? "Yours" : `${opened.whose.name}'s`);

	return (
		<Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
			<DialogContent title="Import AIS or ITR" className="sm:max-w-md">
				<div className="flex flex-col gap-4">
					<input
						ref={picker}
						type="file"
						accept=".json,application/json"
						className="hidden"
						aria-label="AIS or ITR file"
						onChange={(e) => {
							choose(e.target.files?.[0]);
							// so choosing the same file again counts as a change
							e.target.value = "";
						}}
					/>
					{!opened && text === null && (
						<p className="text-pretty text-muted-foreground text-sm">
							The JSON from incometax.gov.in: AIS under Services, or a filed
							return under e-File → View filed returns. It is opened on this
							device, and neither the file nor its password is sent or kept.
						</p>
					)}
					{text === null && (
						<Button
							type="button"
							variant={opened ? "outline" : "default"}
							disabled={busy}
							onClick={() => picker.current?.click()}
							className="h-12 rounded-xl md:h-10"
						>
							<FileUp className="size-4" />
							{opened ? "Choose another file" : "Choose the JSON file"}
						</Button>
					)}

					{text !== null && (
						<form
							className="flex flex-col gap-3"
							onSubmit={(e) => {
								e.preventDefault();
								if (password && !busy) read(text, password);
							}}
						>
							<label
								htmlFor="tax-file-password"
								className="flex flex-col gap-1.5 text-sm"
							>
								The file's password
								<Input
									id="tax-file-password"
									type="password"
									value={password}
									onChange={(e) => setPassword(e.target.value)}
									autoFocus
									autoComplete="off"
									autoCapitalize="none"
									spellCheck={false}
									data-1p-ignore
									data-lpignore="true"
									enterKeyHint="go"
									className={FIELD}
								/>
								<span className="text-muted-foreground text-xs">
									The PAN in small letters, then the date of birth: an example
									is abcpk1234l01011980.
								</span>
							</label>
							<div className="flex gap-2">
								<Button
									type="button"
									variant="ghost"
									disabled={busy}
									onClick={() => {
										setText(null);
										setPassword("");
										setProblem(null);
									}}
									className="h-11 flex-1 rounded-xl md:h-9"
								>
									Another file
								</Button>
								<Button
									type="submit"
									disabled={!password || busy}
									className="h-11 flex-1 rounded-xl md:h-9"
								>
									Open
								</Button>
							</div>
						</form>
					)}

					{preview && (
						<div className="flex flex-col gap-2 rounded-2xl bg-secondary/60 px-4 py-3.5">
							<p className="font-medium text-sm">
								{name ? `${name}: ` : ""}
								{preview.title}
							</p>
							<dl className="flex flex-col gap-1 text-sm">
								{preview.rows.map(([label, value]) => (
									<div key={label} className="flex justify-between gap-4">
										<dt className="text-muted-foreground">{label}</dt>
										<dd className="tnum text-right">{value}</dd>
									</div>
								))}
							</dl>
							{preview.notes.map((n) => (
								<p key={n} className="text-muted-foreground text-xs">
									{n}
								</p>
							))}
						</div>
					)}

					{opened && !opened.whose.known && (
						<fieldset className="flex flex-col gap-2">
							<legend className="pb-2 text-sm">
								Whose is this? Its PAN isn't known yet, and will be saved with
								it.
							</legend>
							{opened.whose.me || opened.whose.people.length > 0 ? (
								<div className="flex flex-wrap gap-2">
									{[
										...(opened.whose.me ? [{ id: ME, name: "Mine" }] : []),
										...opened.whose.people,
									].map((p) => (
										<Button
											key={p.id}
											type="button"
											variant={said === p.id ? "default" : "outline"}
											aria-pressed={said === p.id}
											onClick={() => setSaid(p.id)}
											className="h-11 rounded-xl md:h-9"
										>
											{p.name}
										</Button>
									))}
								</div>
							) : (
								<p className="text-muted-foreground text-sm">
									Everyone here has another PAN. Add the person first, then
									import their file.
								</p>
							)}
						</fieldset>
					)}

					{old && (
						<p
							className={`text-sm ${old.older ? "text-[var(--uncovered)]" : "text-muted-foreground"}`}
						>
							{old.text}
						</p>
					)}
					{problem && (
						<p role="alert" className="text-destructive text-sm">
							{problem}
						</p>
					)}
					{opened && (
						<Button
							type="button"
							disabled={busy || personId === undefined}
							onClick={save}
							className="h-12 rounded-xl font-semibold md:h-10"
						>
							{old?.older ? "Replace it anyway" : "Save"}
						</Button>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}
