import { randomBytes } from "node:crypto";

const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);

/** Returns a cryptographically random nonce for a webview Content-Security-Policy. */
export function getNonce(): string {
    return randomBytes(16).toString("base64url");
}

/**
 * Serializes a value for embedding inside an inline <script> block.
 * Escapes characters that could close the script element or start an
 * HTML comment, plus line separators that are invalid in older JS.
 * Like JSON.stringify, undefined becomes the JS literal `undefined`.
 */
export function serializeForInlineScript(value: unknown): string {
    const json = JSON.stringify(value);
    if (json === undefined) {
        return "undefined";
    }

    return json
        .replaceAll("<", "\\u003c")
        .replaceAll(">", "\\u003e")
        .replaceAll("&", "\\u0026")
        .replaceAll(LINE_SEPARATOR, "\\u2028")
        .replaceAll(PARAGRAPH_SEPARATOR, "\\u2029");
}
