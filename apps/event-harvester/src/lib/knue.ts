import { Buffer } from "node:buffer";
import type { RssItem } from "../types.js";
import { isImageFile } from "./utils.js";

/** An image in a format the AI Gateway model reads. */
export interface AnnouncementImage {
  base64: string;
  mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
}

const USER_AGENT = "knue-event-harvester/1.0";
const TIMEOUT_MS = 15_000;
const IMAGE_HOSTS = ["www.knue.ac.kr", "knue.ac.kr"];
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export async function fetchRssFeed(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`RSS fetch failed: ${response.status}`);
  return response.text();
}

/** Decides by content, not by the Content-Type header. */
function detectImageType(bytes: Buffer): AnnouncementImage["mimeType"] | undefined {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  const header = bytes.toString("ascii", 0, 6);
  if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return undefined;
}

// Trace: AC-4 — error messages and arbitrary names can contain model output.
export function imageErrorClass(error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return error.name;
  if (error instanceof SyntaxError) return "SyntaxError";
  if (error instanceof TypeError) return "TypeError";
  return "Error";
}

/**
 * Fetch the image attached to an announcement. Null when there is none to read: no image file,
 * another host, a missing or oversized file, or an unknown format. Throws when a retry may
 * succeed.
 */
export async function fetchAttachmentImage(
  { attachment, id }: RssItem,
): Promise<(AnnouncementImage & { byteLength: number }) | null> {
  if (!attachment?.url || !isImageFile(attachment.filename)) return null;
  if (!URL.canParse(attachment.url)) return null;
  const source = new URL(attachment.url);
  if (source.protocol !== "https:" || !IMAGE_HOSTS.includes(source.hostname)) return null;

  function skip(cause: string, bytes: number | "unknown", type = "unknown"): null {
    console.warn(`Skipping announcement image for item ${id} cause=${cause} type=${type} bytes=${bytes}`);
    return null;
  }

  function downloadFailed(error: unknown): never {
    throw new Error(`Announcement image download failed cause=${imageErrorClass(error)} type=unknown bytes=unknown`);
  }

  const response = await fetch(source, {
    headers: { "User-Agent": USER_AGENT },
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(downloadFailed);
  if (!response.ok) {
    await response.body?.cancel().catch(downloadFailed);
    // Trace: AC-1, AC-2 — retry timeouts and temporary failures before recording the post.
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      throw new Error(`Announcement image temporarily unavailable (${response.status}) type=unknown bytes=unknown`);
    }
    return skip(`HTTP ${response.status}`, "unknown");
  }
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (contentLength > MAX_IMAGE_BYTES || !response.body) {
    await response.body?.cancel().catch(downloadFailed);
    return contentLength > MAX_IMAGE_BYTES ? skip("OversizedImage", contentLength) : skip("EmptyImage", 0);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read().catch(downloadFailed);
      if (done) break;
      length += value.length;
      chunks.push(value);
      if (length > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(downloadFailed);
        return skip("OversizedImage", length, detectImageType(Buffer.concat(chunks, 12)));
      }
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, length);
  const mimeType = detectImageType(bytes);
  if (!mimeType) return skip(length ? "UnsupportedImage" : "EmptyImage", length);
  return { base64: bytes.toString("base64"), mimeType, byteLength: length };
}
