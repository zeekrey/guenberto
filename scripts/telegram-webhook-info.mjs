const botToken = process.env.TELEGRAM_BOT_TOKEN;

if (!botToken) {
  console.error("Missing required env var: TELEGRAM_BOT_TOKEN");
  process.exit(1);
}

const response = await fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`);
const result = await response.json().catch(() => null);

if (!response.ok || !result?.ok) {
  console.error("Failed to fetch Telegram webhook info:");
  console.error(JSON.stringify(result, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(result.result, null, 2));
