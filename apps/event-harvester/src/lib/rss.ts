import { DiagnosticError, failure } from "./diagnostics.js";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { DOMParser as XmldomParser } from "@xmldom/xmldom";
import type { RssItem } from "../types.js";

// KNUE RSS feeds contain literal U+FFFD in CSS font-family values inside
// <description> (server-side data rot from an old EUC-KR→UTF-8 migration).
// Strip it from human-readable fields; leave <link> untouched so URLs remain
// byte-faithful.
type TextNode = { textContent: string | null } | null | undefined;

function textContent(node: TextNode): string {
  if (!node) return "";
  return (node.textContent ?? "").trim().replace(/\uFFFD+/g, "");
}

function rawTextContent(node: TextNode): string {
  if (!node) return "";
  return (node.textContent ?? "").trim();
}

function parseXmlDocument(xml: string) {
  const parser = new XmldomParser({
    onError: (level: string, message: string) => {
      if (level === "warning" && /Unicode replacement character/i.test(message)) return;
      console.warn(`[xmldom ${level}] RSS parse issue`);
    },
  });
  return parser.parseFromString(xml, "text/xml");
}

/**
 * Stored state is keyed by the id, so it must be the same on every run. Items can share an
 * invalid (or empty) link, so the fallback covers every field.
 */
function extractId(item: Omit<RssItem, "id">): string {
  try {
    const url = new URL(item.link);
    const maybeId = url.searchParams.get("nttNo") ?? url.searchParams.get("articleNo");
    if (maybeId) return maybeId;
    return Buffer.from(item.link).toString("base64url");
  } catch (error) {
    console.error(failure("Failed to parse link for id", error));
    return `invalid-link-${createHash("sha256").update(JSON.stringify(item)).digest("hex")}`;
  }
}

export function parseRss(xml: string): RssItem[] {
  const doc = parseXmlDocument(xml);
  // Trace: AC-1 — A maintenance page must not count as a successfully read empty feed.
  const root = doc.documentElement;
  const channel = root?.getElementsByTagName("channel")[0];
  if (root?.tagName !== "rss" || !channel) throw new DiagnosticError("Expected an RSS feed with a channel");
  const items = Array.from(channel.getElementsByTagName("item"));

  return items.map((item) => {
    const title = textContent(item.getElementsByTagName("title")[0]);
    const link = rawTextContent(item.getElementsByTagName("link")[0]);
    const pubDate = textContent(item.getElementsByTagName("pubDate")[0]);
    const descriptionHtml = textContent(
      item.getElementsByTagName("description")[0],
    );
    const department = textContent(item.getElementsByTagName("department")[0]);

    const attachment = {
      filename: textContent(item.getElementsByTagName("filename1")[0]),
      url: textContent(item.getElementsByTagName("url1")[0]),
      preview: textContent(item.getElementsByTagName("preview1")[0]),
    };

    const cleanAttachment =
      attachment.filename || attachment.url || attachment.preview
        ? attachment
        : undefined;

    const fields = {
      title,
      link,
      pubDate,
      descriptionHtml,
      department: department || undefined,
      attachment: cleanAttachment,
    } satisfies Omit<RssItem, "id">;

    return { id: extractId(fields), ...fields };
  });
}
