const TELEGRAM_ROUTE = "/eve/v1/telegram";

const botToken = process.env.TELEGRAM_BOT_TOKEN;
const secretToken = process.env.TELEGRAM_WEBHOOK_SECRET_TOKEN;
const configuredWebhookUrl = process.env.TELEGRAM_WEBHOOK_URL;

const missing = Object.entries({
  TELEGRAM_BOT_TOKEN: botToken,
  TELEGRAM_WEBHOOK_SECRET_TOKEN: secretToken,
  TELEGRAM_WEBHOOK_URL: configuredWebhookUrl,
})
  .filter(([, value]) => !value)
  .map(([name]) => name);

if (missing.length > 0) {
  console.error(`Missing required env var(s): ${missing.join(", ")}`);
  console.error(`Set TELEGRAM_WEBHOOK_URL to your public Eve Telegram route, e.g. https://your-app.example.com${TELEGRAM_ROUTE}`);
  process.exit(1);
}

function normalizeWebhookUrl(value) {
  const url = new URL(value);

  if (url.protocol !== "https:") {
    throw new Error("TELEGRAM_WEBHOOK_URL must be an HTTPS URL.");
  }

  if (url.pathname === "/" || url.pathname === "") {
    url.pathname = TELEGRAM_ROUTE;
  }

  if (url.pathname !== TELEGRAM_ROUTE) {
    throw new Error(`TELEGRAM_WEBHOOK_URL must end with ${TELEGRAM_ROUTE}. Got: ${url.toString()}`);
  }

  url.search = "";
  url.hash = "";
  return url.toString();
}

let webhookUrl;
try {
  webhookUrl = normalizeWebhookUrl(configuredWebhookUrl);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const response = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    url: webhookUrl,
    secret_token: secretToken,
    allowed_updates: ["message", "callback_query"],
  }),
});

const result = await response.json().catch(() => null);

if (!response.ok || !result?.ok) {
  console.error("Failed to register Telegram webhook:");
  console.error(JSON.stringify(result, null, 2));
  process.exit(1);
}

console.log("Telegram webhook registered successfully.");
console.log(`Webhook URL: ${webhookUrl}`);

if (webhookUrl !== configuredWebhookUrl) {
  console.log(`Note: normalized TELEGRAM_WEBHOOK_URL from ${configuredWebhookUrl} to ${webhookUrl}`);
}
