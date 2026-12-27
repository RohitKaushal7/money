import {
	type AisFile,
	type ItrFile,
	type ReadResult,
	readAis,
	readItr,
} from "@money/shared";

/**
 * Opens a file from the income tax portal here, on the owner's device: neither it nor its password is ever sent
 * anywhere. An AIS is locked (32 hex digits of IV, 32 of salt, then base64: AES-256-CBC, with the key derived by
 * PBKDF2 from the password); a return is plain JSON.
 */

const LOCKED = /^([0-9a-f]{32})([0-9a-f]{32})([A-Za-z0-9+/=\s]+)$/i;
/** What the portal puts between the PAN and the date of birth before deriving the key. */
const SEPARATOR = "GQ39%*g";
const ROUNDS = 1000;

const WRONG_PASSWORD =
	"That password doesn't open this file. It's the PAN in small letters, then the date of birth as DDMMYYYY.";
const NOT_A_TAX_FILE = "This isn't an AIS or ITR file.";

const clean = (text: string) => text.replace(/^\uFEFF/, "").trim();
const refuse = (reason: string) => ({ ok: false, reason }) as const;

export function needsPassword(text: string): boolean {
	return LOCKED.test(clean(text));
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
}

/** The JSON inside a locked file, or null when the password doesn't fit. */
async function unlock(
	[, iv = "", salt = "", data = ""]: RegExpExecArray,
	password: string,
): Promise<unknown> {
	const [, pan, born] =
		/^([a-z]{5}\d{4}[a-z])(\d{8})$/.exec(
			password.toLowerCase().replace(/[^a-z0-9]/g, ""),
		) ?? [];
	if (!pan || !born) return null;
	try {
		const secret = await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode(`${pan}${SEPARATOR}${born}`),
			"PBKDF2",
			false,
			["deriveKey"],
		);
		const key = await crypto.subtle.deriveKey(
			{
				name: "PBKDF2",
				hash: "SHA-256",
				salt: fromHex(salt),
				iterations: ROUNDS,
			},
			secret,
			{ name: "AES-CBC", length: 256 },
			false,
			["decrypt"],
		);
		const bytes = Uint8Array.from(atob(data.replace(/\s/g, "")), (c) =>
			c.charCodeAt(0),
		);
		const plain = await crypto.subtle.decrypt(
			{ name: "AES-CBC", iv: fromHex(iv) },
			key,
			bytes,
		);
		return JSON.parse(new TextDecoder().decode(plain));
	} catch {
		// Wrong key: bad padding, or, once in a few hundred, padding that happens to fit around noise.
		return null;
	}
}

export async function openTaxFile(
	raw: string,
	password: string,
): Promise<ReadResult<AisFile | ItrFile>> {
	const text = clean(raw);
	if (text.startsWith("%PDF"))
		return refuse("That's the PDF. Download the JSON instead.");
	const locked = LOCKED.exec(text);
	if (locked) {
		if (!globalThis.crypto?.subtle)
			return refuse("Opening an AIS needs a secure (https) connection.");
		const json = await unlock(locked, password);
		return json === null ? refuse(WRONG_PASSWORD) : readAis(json);
	}
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return refuse(NOT_A_TAX_FILE);
	}
	if (json === null || typeof json !== "object") return refuse(NOT_A_TAX_FILE);
	if ("ITR" in json) return readItr(json);
	return "partB" in json ? readAis(json) : refuse(NOT_A_TAX_FILE);
}
