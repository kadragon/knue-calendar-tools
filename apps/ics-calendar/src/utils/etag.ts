/**
 * Hash text to 16 hex characters (the first 64 bits of its SHA-256).
 */
export async function hashText(text: string): Promise<string> {
	const hashBuffer = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return Array.from(new Uint8Array(hashBuffer))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("")
		.substring(0, 16);
}

/**
 * Generates an ETag hash for HTTP caching based on content
 * @param data - The content to generate an ETag for
 * @returns Promise<string> - The ETag value in quotes
 */
export async function generateEtag(data: string): Promise<string> {
	return `"${await hashText(data)}"`;
}

/**
 * True when an If-None-Match header names the ETag: `*`, or a list with an entry that
 * equals it apart from the weak prefix. A quoted tag may contain a comma.
 */
export function matchesIfNoneMatch(
	ifNoneMatch: string | null,
	etag: string,
): boolean {
	const opaqueTag = (tag: string) => tag.replace(/^W\//, "");
	const tags = ifNoneMatch?.match(/(?:W\/)?"[^"]*"|[^\s,]+/g) ?? [];
	return tags.some((tag) => tag === "*" || opaqueTag(tag) === opaqueTag(etag));
}
