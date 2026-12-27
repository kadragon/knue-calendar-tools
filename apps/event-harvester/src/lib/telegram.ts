// GENERATED FROM SPEC-TELEGRAM-NOTIFICATION-001

import { failure } from './diagnostics.js';
import { TelegramNotificationPayload } from '../types.js';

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
  env: Env
): Promise<void> {
  // AC-2: Validate environment variables
  const botToken = env.TELEGRAM_BOT_TOKEN;
  const userId = env.TELEGRAM_USER_ID;

  if (!botToken) {
    console.warn('[Telegram] TELEGRAM_BOT_TOKEN is not configured');
    return;
  }

  if (!userId) {
    console.warn('[Telegram] TELEGRAM_USER_ID is not configured');
    return;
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
      signal: AbortSignal.timeout(10_000),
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

    // AC-3: Handle API errors silently
    if (!response.ok) {
      await response.body?.cancel();
      console.error(
        `[Telegram] Failed to send message: ${response.status}`
      );
      return;
    }

    console.log('[Telegram] Notification sent successfully');
  } catch (error) {
    // AC-3: Log network errors and continue
    console.error(failure('[Telegram] Error sending notification', error));
    return;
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
