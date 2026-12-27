import { inspect } from "node:util";

/** A PAN as it might be typed: any case, spaces between the characters. */
const PAN_SHAPED =
	/(?<![A-Za-z0-9])(?:[A-Za-z]\s?){5}(?:\d\s?){4}[A-Za-z](?![A-Za-z0-9])/g;
/** A `pan` field printed from a rejected input, which may be mistyped and so not shaped like one. */
const PAN_FIELD = /(\bpan["']?\s*:\s*)(["'`])(?:(?!\2).)*\2/g;

/**
 * `console.error` for errors that may carry a request's input or a query's parameters: a validation error holds
 * the raw input, and a failed insert prints its values. PANs are blanked before anything is printed (ADR-0019).
 */
export function logError(...args: unknown[]): void {
	console.error(
		...args.map((a) =>
			(typeof a === "string" ? a : inspect(a, { depth: 6 }))
				.replace(PAN_FIELD, "$1$2[hidden]$2")
				.replace(PAN_SHAPED, "[hidden]"),
		),
	);
}
