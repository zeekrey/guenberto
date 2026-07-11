# Guenberto

Guenberto is a personal life-organization agent built with [eve](https://eve.dev). It runs as an HTTP/Telegram agent, answers in German, reads and manages iCloud Calendar events, and can store long-term user knowledge in an S3-compatible markdown knowledge base.

> **Privacy note:** this agent is designed for personal data such as calendars, preferences, and knowledge notes. Keep deployments private, store secrets only in environment variables, and do not commit `.env` files.

## Table of contents

- [Features](#features)
- [Requirements](#requirements)
- [Configuration](#configuration)
- [Run locally](#run-locally)
- [Telegram setup](#telegram-setup)
- [Deploy to Vercel](#deploy-to-vercel)
- [Post-deploy checklist](#post-deploy-checklist)
- [Useful scripts](#useful-scripts)
- [Project structure](#project-structure)
- [Contributing](#contributing)
- [Security and maintenance](#security-and-maintenance)

## Features

- Telegram channel for private chats and group mentions/replies.
- iCloud Calendar tools for listing, creating, and managing events.
- Long-term memory and knowledge wiki backed by S3-compatible object storage.
- Human approval before calendar writes.
- Local development with the eve TUI and production deployment on Vercel.

## Requirements

- Node.js `24.x`.
- npm.
- A Vercel account for hosted deployment.
- Access to a model through one of:
  - Vercel AI Gateway / `AI_GATEWAY_API_KEY`, or
  - another AI SDK provider configured in `agent/agent.ts`.
- A Telegram bot from BotFather.
- An Apple ID with an app-specific password for iCloud CalDAV.
- An S3-compatible bucket/endpoint for the knowledge store.

## Configuration

Copy the example environment file and fill in your own values:

```bash
cp .env.example .env
```

### Required environment variables

| Variable | Required for | Description |
| --- | --- | --- |
| `AI_GATEWAY_API_KEY` | Local model calls | Vercel AI Gateway API key. On Vercel, you can instead use project-linked AI Gateway/OIDC if configured for the project. |
| `TELEGRAM_BOT_TOKEN` | Telegram | Bot token from BotFather. |
| `TELEGRAM_USERNAME` | Telegram | Bot username without `@`, for example `guenberto_bot`. |
| `TELEGRAM_WEBHOOK_SECRET_TOKEN` | Telegram | Long random value sent by Telegram with webhook requests. Generate with `openssl rand -hex 32`. |
| `TELEGRAM_WEBHOOK_URL` | Webhook registration | Public URL ending in `/eve/v1/telegram`, for example `https://your-app.vercel.app/eve/v1/telegram`. |
| `ICLOUD_CALDAV_USERNAME` | Calendar tools | Apple ID email address. |
| `ICLOUD_CALDAV_APP_PASSWORD` | Calendar tools | Apple app-specific password, not your Apple ID password. |
| `S3_ENDPOINT` | Knowledge/memory | S3-compatible endpoint host or URL, for example `fsn1.your-objectstorage.com`. |
| `S3_ACCESS_KEY_ID` | Knowledge/memory | S3 access key. |
| `S3_SECRET_ACCESS_KEY` | Knowledge/memory | S3 secret key. |

### Optional environment variables

| Variable | Description |
| --- | --- |
| `ICLOUD_CALENDAR_NAME` | Default calendar name when a tool is not checking all calendars. |
| `ICLOUD_CALENDAR_TIMEZONE` | Defaults to `Europe/Berlin`. |
| `ICLOUD_CALDAV_BASE_URL` | Defaults to iCloud CalDAV. Override only for compatible CalDAV hosts. |
| `ICLOUD_CALENDAR_URL` | Pin a specific calendar URL if calendar discovery is not desired. |
| `S3_REGION` | Usually inferred from the endpoint (`fsn1`, `nbg1`, `hel1`). Set explicitly for non-standard endpoints. |
| `S3_BUCKET` | Required if the access key cannot list exactly one bucket. When set, this exact bucket is used for all knowledge/memory reads and writes. |
| `S3_KNOWLEDGE_PREFIX` | Prefix inside the bucket, for example `prod`. Memory objects are stored below `<S3_KNOWLEDGE_PREFIX>/memory/`. |
| `ALLOW_PERSONAL_MEMORY_FALLBACK` | Local/dev-only fallback for unauthenticated sessions. Do not enable in production. |

### S3 storage layout

With `S3_KNOWLEDGE_PREFIX=prod`, long-term memory is stored and read from:

```text
prod/memory/cards/<memory-id>.md
prod/memory/index.md
prod/memory/log.md
```

Knowledge wiki objects continue to use their own S3-backed knowledge layout.

## Run locally

Install dependencies:

```bash
npm install
```

Start the eve development server/TUI:

```bash
npm run dev
```

In another terminal, you can run health or type checks:

```bash
npm run typecheck
npm run build
```

If you want to test Telegram locally, expose the local server with a secure tunnel such as `ngrok` or `cloudflared`, set `TELEGRAM_WEBHOOK_URL` to the tunnel URL plus `/eve/v1/telegram`, then register the webhook:

```bash
npm run telegram:webhook:set
npm run telegram:webhook:info
```

## Telegram setup

1. Open Telegram and chat with [@BotFather](https://t.me/BotFather).
2. Create a bot with `/newbot`.
3. Copy the bot token into `TELEGRAM_BOT_TOKEN`.
4. Copy the bot username into `TELEGRAM_USERNAME` without the leading `@`.
5. Generate a webhook secret:

   ```bash
   openssl rand -hex 32
   ```

   Put it in `TELEGRAM_WEBHOOK_SECRET_TOKEN`.
6. After the app is deployed or tunneled, set `TELEGRAM_WEBHOOK_URL` to:

   ```text
   https://<your-public-host>/eve/v1/telegram
   ```

7. Register the webhook:

   ```bash
   npm run telegram:webhook:set
   ```

8. Verify Telegram sees the webhook:

   ```bash
   npm run telegram:webhook:info
   ```

The bot responds to private messages. In groups, it responds when it is mentioned, when a command targets it, or when someone replies to one of its messages.

## Deploy to Vercel

### 1. Prepare the repository

Make sure the project builds locally before deploying:

```bash
npm install
npm run typecheck
npm run build
```

### 2. Create/link a Vercel project

Either import the Git repository in the Vercel dashboard or use the CLI:

```bash
npx vercel link
```

Use the default build command from `package.json`:

```text
npm run build
```

The eve build writes Vercel Build Output when running on Vercel, so no custom Vercel framework preset is required.

### 3. Add Vercel environment variables

Add the same production secrets from `.env.example` to the Vercel project settings:

```bash
npx vercel env add TELEGRAM_BOT_TOKEN production
npx vercel env add TELEGRAM_USERNAME production
npx vercel env add TELEGRAM_WEBHOOK_SECRET_TOKEN production
npx vercel env add ICLOUD_CALDAV_USERNAME production
npx vercel env add ICLOUD_CALDAV_APP_PASSWORD production
npx vercel env add S3_ENDPOINT production
npx vercel env add S3_ACCESS_KEY_ID production
npx vercel env add S3_SECRET_ACCESS_KEY production
```

Also add any optional variables you use, such as `S3_BUCKET`, `S3_KNOWLEDGE_PREFIX`, `ICLOUD_CALENDAR_NAME`, and `ICLOUD_CALENDAR_TIMEZONE`.

For model access, configure Vercel AI Gateway for the project or add `AI_GATEWAY_API_KEY` as a Vercel environment variable.

### 4. Deploy

Deploy a preview:

```bash
npx vercel deploy
```

Deploy production:

```bash
npx vercel deploy --prod
```

### 5. Set the Telegram webhook to the deployed URL

After Vercel prints the production URL, set `TELEGRAM_WEBHOOK_URL` locally and in Vercel to the deployed Telegram route:

```text
https://<your-project>.vercel.app/eve/v1/telegram
```

Then register the webhook from your machine using your local `.env`:

```bash
npm run telegram:webhook:set
npm run telegram:webhook:info
```

If you later move to a custom domain, update `TELEGRAM_WEBHOOK_URL` and run `npm run telegram:webhook:set` again.

### 6. Smoke-test the deployment

Health check:

```bash
curl https://<your-project>.vercel.app/eve/v1/health
```

Interactive eve TUI against production:

```bash
npx eve dev https://<your-project>.vercel.app
```

Telegram check:

1. Send a private message to the bot.
2. Confirm it replies.
3. If using a group, add the bot and mention `@<bot_username>` or reply to one of its messages.

## Post-deploy checklist

- [ ] Vercel deployment succeeds.
- [ ] `https://<host>/eve/v1/health` returns a healthy response.
- [ ] All production environment variables are set in Vercel.
- [ ] `TELEGRAM_WEBHOOK_URL` points at the production `/eve/v1/telegram` route.
- [ ] `npm run telegram:webhook:info` shows the expected URL and no recent webhook errors.
- [ ] A private Telegram message reaches the agent and receives a response.
- [ ] iCloud calendar reads work with the app-specific password.
- [ ] S3-compatible storage smoke tests pass if the knowledge store is enabled:

  ```bash
  npm run learning:s3:smoke
  npm run learning:memory:smoke
  ```

## Useful scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start eve locally. |
| `npm run build` | Build the eve agent. On Vercel this produces Vercel Build Output. |
| `npm run start` | Start the built agent output. |
| `npm run typecheck` | Run TypeScript checks. |
| `npm run telegram:webhook:set` | Register the Telegram webhook using `.env`. |
| `npm run telegram:webhook:info` | Print Telegram webhook status. |
| `npm run learning:s3:smoke` | Smoke-test the S3-backed knowledge store. |
| `npm run learning:memory:smoke` | Smoke-test memory helper behavior and the fixed `memory/` object path. |
| `npm run learning:wiki:smoke` | Smoke-test wiki helper behavior. |

## Project structure

```text
agent/
  agent.ts                 # Root eve agent definition and model selection
  instructions.md          # System behavior and operating guidelines
  channels/
    eve.ts                 # Built-in eve HTTP channel
    telegram.ts            # Telegram webhook channel
  tools/                   # Calendar, memory, and knowledge tools
  lib/                     # CalDAV and S3-backed learning implementation
scripts/
  register-telegram-webhook.mjs
  telegram-webhook-info.mjs
  smoke-learning-s3.mjs
```

## Contributing

Contributions are welcome once a license has been added. For maintainable changes:

1. Open an issue for larger changes before starting work.
2. Keep secrets and personal data out of fixtures, logs, screenshots, and pull requests.
3. Run the checks before submitting:

   ```bash
   npm run typecheck
   npm run build
   ```

4. Document new environment variables in both `.env.example` and this README.
5. Include setup or migration notes when changing Telegram, calendar, storage, or deployment behavior.

## Security and maintenance

- Never commit `.env`, `.env.local`, Vercel output, workflow data, or logs.
- Use Apple app-specific passwords for iCloud; rotate them if exposed.
- Rotate `TELEGRAM_WEBHOOK_SECRET_TOKEN` when changing deployments or if logs/secrets are exposed.
- Keep Telegram, iCloud, S3, and model credentials scoped to this project when possible.
- Replace `placeholderAuth()` in `agent/channels/eve.ts` before exposing a browser-facing production UI. The Telegram channel is protected by Telegram's webhook secret token, but the generic eve HTTP channel should still have an intentional production auth policy for non-local clients.
- Run `npm run typecheck` and `npm run build` before opening pull requests or deploying.

## License

No license has been specified yet. Add a `LICENSE` file before accepting external contributions.
