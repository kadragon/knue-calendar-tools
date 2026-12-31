// GENERATED FROM SPEC-TELEGRAM-NOTIFICATION-001

import { errorClass } from './diagnostics.js';
import { TelegramNotificationPayload } from '../types.js';

const TELEGRAM_TIMEOUT_MS = 10_000;

interface Env {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_USER_ID?: string;
}

/**
 * Send Telegram notification when a new calendar event is created
 *
 * Trace: SPEC-TELEGRAM-NOTIFICATION-001
 * - AC-1: Send message with event details
 * - AC-2: Handle missing env vars gracefully
 * - AC-3: Handle API errors without blocking caller
 * - AC-4: Format message with emoji and markdown
 */
export async function sendNotification(
  payload: TelegramNotificationPayload,
  env: Env,
  remainingMs = TELEGRAM_TIMEOUT_MS,
): Promise<'sent' | 'skipped' | 'failed' | 'unknown'> {
  // AC-2: Validate environment variables
  const botToken = env.TELEGRAM_BOT_TOKEN;
  const userId = env.TELEGRAM_USER_ID;

  if (!botToken) {
    console.warn('[Telegram] TELEGRAM_BOT_TOKEN is not configured');
    return 'skipped';
  }

  if (!userId) {
    console.warn('[Telegram] TELEGRAM_USER_ID is not configured');
    return 'skipped';
  }

  if (remainingMs <= 0) {
    console.error('[Telegram] Harvest deadline reached before sending');
    return 'failed';
  }

  try {
    // AC-1, AC-4: Format message with event details
    const message = formatMessage(payload);

    // Build Telegram Bot API URL
    const apiUrl = `https://api.telegram.org/bot${botToken}/sendMessage`;

    // Send message via Telegram Bot API
    // Trace: SPEC-TELEGRAM-IMPROVEMENTS-001, AC-1 (disable_web_page_preview)
    const response = await fetch(apiUrl, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.min(remainingMs, TELEGRAM_TIMEOUT_MS)),
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chat_id: userId,
        text: message,
        parse_mode: 'MarkdownV2',
        disable_web_page_preview: true,
      }),
    });

    // Trace: AC-1 — A timed-out request may already have delivered the message.
    if (!response.ok) {
      await response.body?.cancel();
      const status = response.status;
      console.error(`[Telegram] Failed to send message: ${status}`);
      return status >= 400 && status < 500 && status !== 408 ? 'failed' : 'unknown';
    }

    const result = await response.json() as { ok?: unknown } | null;
    if (result?.ok !== true) {
      console.error('[Telegram] No delivery confirmation');
      return result?.ok === false ? 'failed' : 'unknown';
    }
    console.log('[Telegram] Notification sent successfully');
    return 'sent';
  } catch (error) {
    console.error(`[Telegram] Error sending notification — ${errorClass(error)}`);
    return 'unknown';
  }
}

/**
 * Format notification message with emoji and markdown
 * AC-4: Include event title, RSS link, and calendar link
 * Trace: SPEC-TELEGRAM-IMPROVEMENTS-001, AC-3
 */
function formatMessage(payload: TelegramNotificationPayload): string {
  const { eventTitle, rssUrl, eventUrl } = payload;

  const lines: string[] = [
    '🎉 *새로운 캘린더 이벤트가 생성되었습니다*',
    '',
  ];

  // Add title if present
  if (eventTitle) {
    lines.push(`📝 *제목:* ${escapeMarkdown(eventTitle)}`);
    lines.push('');
  }

  // Add RSS link with [바로가기] text
  lines.push(`🔗 *원문 링크:*`);
  lines.push(`[바로가기](${escapeMarkdown(rssUrl)})`);
  lines.push('');

  // Add calendar link with [바로가기] text
  lines.push(`📅 *캘린더 링크:*`);
  lines.push(`[바로가기](${escapeMarkdown(eventUrl)})`);

  return lines.join('\n');
}

/**
 * Escape special markdown characters for MarkdownV2
 * Backslashes must be escaped first to prevent double-escaping
 */
function escapeMarkdown(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/[_*[\].()~`>#+\-=|{}.!]/g, '\\$&');
}
