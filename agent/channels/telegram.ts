import {
  defaultTelegramAuth,
  telegramChannel,
  type TelegramMessage,
} from "eve/channels/telegram";

function normalizeTelegramUsername(username: string | undefined): string | undefined {
  const trimmed = username?.trim();
  if (!trimmed) return undefined;
  return trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
}

function shouldDispatchTelegramMessage(message: TelegramMessage, botUsername: string | undefined): boolean {
  if (message.from?.isBot === true || message.chat.type === "channel") return false;

  const text = message.text || message.caption;
  if (text.trim().length === 0 && message.attachments.length === 0) return false;

  if (message.chat.type === "private") return true;
  if (message.replyToMessage?.from?.isBot === true) return true;
  if (isBotCommand(text, botUsername)) return true;
  if (botUsername && text.toLowerCase().includes(`@${botUsername.toLowerCase()}`)) return true;

  return false;
}

function isBotCommand(text: string, botUsername: string | undefined): boolean {
  const match = /^\/(?<command>[A-Za-z0-9_]+)(?:@(?<target>[A-Za-z0-9_]+))?(?:\s|$)/u.exec(text);
  if (!match) return false;

  const target = match.groups?.target;
  return target === undefined || (botUsername !== undefined && target.toLowerCase() === botUsername.toLowerCase());
}

const botUsername = normalizeTelegramUsername(process.env.TELEGRAM_USERNAME);
const botToken = process.env.TELEGRAM_BOT_TOKEN;
const webhookSecretToken = process.env.TELEGRAM_WEBHOOK_SECRET_TOKEN;

export default telegramChannel({
  botUsername,
  credentials: {
    botToken,
    webhookSecretToken,
  },
  async onMessage(ctx, message) {
    const dispatch = shouldDispatchTelegramMessage(message, botUsername);

    if (!dispatch) return null;

    await ctx.telegram.startTyping();
    return {
      auth: defaultTelegramAuth(message),
      context: [
        `User default timezone: ${process.env.ICLOUD_CALENDAR_TIMEZONE ?? "Europe/Berlin"}. Interpret CEST/CET as Europe/Berlin unless the user says otherwise.`,
      ],
    };
  },
  events: {
    async "message.completed"(eventData, channel) {
      if (eventData.finishReason === "tool-calls" || !eventData.message) return;
      await channel.telegram.post(eventData.message);
    },
    async "turn.failed"(eventData, channel) {
      await channel.telegram.post("I hit an error while handling your request. Please try again.");
    },
    async "session.failed"(eventData, channel) {
      await channel.telegram.post("This session failed. Please send a new message to continue.");
    },
  },
});
