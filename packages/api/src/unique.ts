/**
 * Two saves at once can both pass a "that name is taken" check; the table's own unique index then stops the
 * second. Returns what SQLite said was taken ("people.pan", "index 'banks_name_idx'"), or null for any other error.
 */
export function uniqueFailure(e: unknown): string | null {
	for (let cause = e; cause instanceof Error; cause = cause.cause) {
		const taken = /UNIQUE constraint failed: (.+)/.exec(cause.message)?.[1];
		if (taken) return taken;
	}
	return null;
}
