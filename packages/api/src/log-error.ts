import { inspect } from "node:util";

/** A PAN as it might be typed: any case, spaces between the characters. */
const PAN_SHAPED =
	/(?<![A-Za-z0-9])(?:[A-Za-z]\s?){5}(?:\d\s?){4}[A-Za-z](?![A-Za-z0-9])/g;
/** A credit card number as it might be typed: 15 or 16 digits, spaces or hyphens between them. */
const CARD_NUMBER = /(?<!\d)\d(?:[ -]?\d){14,15}(?!\d)/g;
/** A `pan`, `last4` or `payer` field printed from a rejected input, which may be mistyped and so not shaped like one. */
const SECRET_FIELD =
	/(\b(?:pan|last4|payer)["']?\s*:\s*)(["'`])(?:(?!\2).)*\2/g;

/**
 * `console.error` for errors that may carry a request's input or a query's parameters: a validation error holds
 * the raw input, and a failed insert prints its values. PANs (ADR-0019) and card numbers are blanked before anything is printed.
 */
export function logError(...args: unknown[]): void {
	console.error(
		...args.map((a) =>
			(typeof a === "string" ? a : inspect(a, { depth: 6 }))
				.replace(SECRET_FIELD, "$1$2[hidden]$2")
				.replace(PAN_SHAPED, "[hidden]")
				.replace(CARD_NUMBER, "[hidden]"),
		),
	);
}
