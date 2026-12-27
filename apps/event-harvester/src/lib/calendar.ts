import { DiagnosticError, failure } from "./diagnostics.js";
import type { CalendarEventInput, ProcessedRecord, GoogleCalendarAttachment } from "../types.js";

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

interface AccessTokenResponse {
  access_token: string;
  expires_in: number;
  token_type: string;
}

export interface CalendarEnv {
  GOOGLE_SERVICE_ACCOUNT_JSON: string;
  GOOGLE_CALENDAR_ID: string;
}

export interface GoogleCalendarEvent {
  id: string;
  status?: string;
  recovered?: true; // Resolved from an earlier insert with the same application event ID
  htmlLink?: string; // Absolute link to this event in Google Calendar Web UI
  summary?: string;
  description?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  attachments?: Array<{
    fileUrl: string;
    mimeType: string;
    title?: string;
  }>;
  extendedProperties?: {
    private?: Record<string, string>;
  };
}

const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/calendar";
const CALENDAR_TIMEOUT_MS = 20_000;

type JwtPayload = Record<string, unknown>;

function base64UrlEncode(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 = btoa(binary);
  return base64.replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\s+/g, "");
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function signJwt(payload: JwtPayload, serviceAccount: ServiceAccount): Promise<string> {
  const header = {
    alg: "RS256",
    typ: "JWT",
  };
  const encoder = new TextEncoder();
  const privateKeyBuffer = pemToArrayBuffer(serviceAccount.private_key);
  const headerEncoded = base64UrlEncode(encoder.encode(JSON.stringify(header)));
  const payloadEncoded = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const unsignedToken = `${headerEncoded}.${payloadEncoded}`;

  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    privateKeyBuffer,
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    encoder.encode(unsignedToken),
  );

  const signatureEncoded = base64UrlEncode(signature);
  return `${unsignedToken}.${signatureEncoded}`;
}

function parseServiceAccount(env: CalendarEnv): ServiceAccount {
  try {
    const parsed = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON) as ServiceAccount;
    if (!parsed.client_email || !parsed.private_key) {
      throw new DiagnosticError("Invalid service account JSON");
    }
    return parsed;
  } catch {
    throw new DiagnosticError("Invalid service account JSON");
  }
}

export async function obtainAccessToken(env: CalendarEnv): Promise<string> {
  const serviceAccount = parseServiceAccount(env);
  const now = Math.floor(Date.now() / 1000);
  const payload: JwtPayload = {
    iss: serviceAccount.client_email,
    sub: serviceAccount.client_email,
    aud: serviceAccount.token_uri ?? DEFAULT_TOKEN_URI,
    scope: SCOPE,
    iat: now,
    exp: now + 3600,
  };

  const assertion = await signJwt(payload, serviceAccount);
  const response = await fetch(serviceAccount.token_uri ?? DEFAULT_TOKEN_URI, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(CALENDAR_TIMEOUT_MS),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw new DiagnosticError(`Google OAuth error: ${response.status}`);
  }

  const data = (await response.json()) as AccessTokenResponse;
  return data.access_token;
}

export async function listEvents(
  env: CalendarEnv,
  token: string,
  params: { timeMin: string; timeMax: string },
): Promise<GoogleCalendarEvent[]> {
  const allEvents: GoogleCalendarEvent[] = [];
  let nextPageToken: string | undefined;
  const signal = AbortSignal.timeout(CALENDAR_TIMEOUT_MS);

  do {
    const url = new URL(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(env.GOOGLE_CALENDAR_ID)}/events`,
    );
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("orderBy", "startTime");
    // The API maximum: all pages share one timeout, and this list failing ends the run.
    url.searchParams.set("maxResults", "2500");
    url.searchParams.set("timeMin", params.timeMin);
    url.searchParams.set("timeMax", params.timeMax);

    if (nextPageToken) {
      url.searchParams.set("pageToken", nextPageToken);
    }

    const response = await fetch(url.toString(), {
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!response.ok) {
      console.error(`Failed to list events — HTTP ${response.status}`);
      throw new DiagnosticError(`Google Calendar list error ${response.status}`);
    }

    const data = (await response.json()) as {
      items?: GoogleCalendarEvent[];
      nextPageToken?: string;
    };
    if (data.items) {
      allEvents.push(...data.items);
    }
    nextPageToken = data.nextPageToken;
  } while (nextPageToken);

  return allEvents;
}

// An expanded, time-bounded listing can omit a live recurring or rescheduled event.
export async function isEventDeleted(
  env: CalendarEnv, token: string, eventId: string, remainingMs: number,
): Promise<boolean> {
  const calendar = encodeURIComponent(env.GOOGLE_CALENDAR_ID);
  const url = `https://www.googleapis.com/calendar/v3/calendars/${calendar}/events/${encodeURIComponent(eventId)}`;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(Math.min(remainingMs, CALENDAR_TIMEOUT_MS)),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.status === 404 || response.status === 410) return true;
    if (!response.ok) throw new DiagnosticError(`Calendar lookup error ${response.status}`);
    const event = await response.json() as GoogleCalendarEvent;
    return event.id === eventId && event.status === "cancelled";
  } catch (error) {
    // A failed check must not discard an alert after the plan has completed.
    console.warn(failure("Could not check saved event for deletion", error));
    return false;
  }
}

/**
 * Create the event under an ID the caller derives from its source, so a repeated call finds the
 * event of an earlier one instead of adding a second. Throws when the ID belongs to another post.
 */
export async function createEvent(
  env: CalendarEnv,
  token: string,
  { eventId, input, meta, attachment, deadline = Infinity }: {
    eventId: string;
    input: CalendarEventInput;
    meta: ProcessedRecord;
    attachment?: GoogleCalendarAttachment;
    deadline?: number;
  },
): Promise<GoogleCalendarEvent> {
  const startDate = input.startDate;
  const endDate = input.endDate;

  let start: { date?: string; dateTime?: string };
  let end: { date?: string; dateTime?: string };

  if (input.startTime && input.endTime) {
    // Timed event
    const startDateTime = `${startDate}T${input.startTime}:00+09:00`; // Assume KST
    const endDateTime = `${endDate}T${input.endTime}:00+09:00`;
    start = { dateTime: startDateTime };
    end = { dateTime: endDateTime };
  } else {
    // All-day event
    start = { date: startDate };
    end = { date: exclusiveEndDate(endDate) };
  }

  const body: Record<string, unknown> = {
    id: eventId,
    summary: input.title,
    description: input.description,
    start,
    end,
    extendedProperties: {
      private: {
        nttNo: meta.nttNo,
        hash: meta.hash,
        summaryHash: meta.hash,
        feedId: meta.feedId,
        knueHarvestId: eventId,
        splitOtherDate: input.splitOtherDate,
      },
    },
  };

  // AC-4, AC-5: Google Calendar attachments 추가
  if (attachment) {
    body.attachments = [attachment];
  }

  // Google Calendar API requires supportsAttachments=true when attachments are present
  const url = new URL(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(env.GOOGLE_CALENDAR_ID)}/events`,
  );
  if (attachment) {
    url.searchParams.set("supportsAttachments", "true");
  }

  const lookupOwnedEvent = async (signal: AbortSignal): Promise<GoogleCalendarEvent> => {
    url.pathname += `/${encodeURIComponent(eventId)}`;
    url.search = "";
    const existing = await fetch(url.toString(), {
      signal,
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!existing.ok) throw new DiagnosticError(`Google Calendar conflict lookup error ${existing.status}`);

    const event = await existing.json() as GoogleCalendarEvent;
    const properties = event?.extendedProperties?.private;
    if (event?.id !== eventId || event.status === "cancelled" || properties?.knueHarvestId !== eventId ||
        properties.nttNo !== meta.nttNo || properties.feedId !== meta.feedId) {
      throw new DiagnosticError("Google Calendar event ownership mismatch");
    }
    return { ...event, recovered: true };
  };

  const signal = AbortSignal.timeout(CALENDAR_TIMEOUT_MS);
  const payload = JSON.stringify(body);
  let response: Response;
  let event: GoogleCalendarEvent | undefined;
  try {
    response = await fetch(url.toString(), {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: payload,
    });
    // Trace: AC-1 — The gateway can fail after Calendar commits the insert.
    if (response.status === 502 || response.status === 504) {
      await response.body?.cancel();
      throw new DiagnosticError(`Google Calendar create error ${response.status}`);
    }
    if (response.ok) event = await response.json() as GoogleCalendarEvent;
  } catch (error) {
    // Trace: AC-1, AC-2 — A lost response can hide a committed insert from the next post.
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw error;
    try {
      return await lookupOwnedEvent(AbortSignal.timeout(Math.min(remaining, CALENDAR_TIMEOUT_MS)));
    } catch {
      throw error;
    }
  }

  if (response.status === 409) return lookupOwnedEvent(signal);
  if (!response.ok) {
    console.error(`Failed to create calendar event — HTTP ${response.status}`);
    throw new DiagnosticError(`Google Calendar create error ${response.status}`);
  }

  if (event?.id !== eventId) {
    throw new DiagnosticError("Google Calendar event ID mismatch");
  }
  return event;
}

/** Link to the event in the Google Calendar web UI. */
export function eventUrl(env: CalendarEnv, event: GoogleCalendarEvent): string {
  if (event.htmlLink != null) return event.htmlLink;
  const eid = base64UrlEncode(new TextEncoder().encode(`${event.id} ${env.GOOGLE_CALENDAR_ID}`));
  return `https://calendar.google.com/calendar/u/0/r/event?eid=${eid}`;
}

export function exclusiveEndDate(date: string): string {
  const base = new Date(`${date}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + 1);
  return base.toISOString().slice(0, 10);
}
