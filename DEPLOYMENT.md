# CampaignCue Production Deployment

This app runs as a single Next.js service on **Vercel** backed by **PostgreSQL** (e.g., Neon).  
Redis and the separate BullMQ worker have been removed — incoming webhooks are processed via Next.js `after()`. See [docs/redis-removal-tradeoffs.md](docs/redis-removal-tradeoffs.md) for trade-offs and future scale-up options.

## Required Environment Variables

Copy `.env.example` and set every value in Vercel:

- `DATABASE_URL`
- `NEXTAUTH_URL`
- `NEXTAUTH_SECRET`
- `CRON_SECRET`
- `ENCRYPTION_KEY`
- `RESEND_API_KEY`
- `EMAIL_FROM`
- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `STRIPE_PRICE_PRO`
- `STRIPE_PRICE_AGENCY`
- `META_GRAPH_API_VERSION`
- `INSTAGRAM_APP_ID`
- `INSTAGRAM_APP_SECRET`
- `FACEBOOK_APP_SECRET`
- `WEBHOOK_VERIFY_TOKEN`

`ENCRYPTION_KEY` must be 64 hex characters. Generate one with:

```bash
openssl rand -hex 32
```

## Database

Run migrations before starting production traffic:

```bash
npm ci
npm run db:generate
npm run db:migrate
```

## Vercel Web/API

1. Create or update your Vercel project from this repository.
2. Ensure all environment variables above are set (and remove `REDIS_URL` if previously configured).
3. Set the production domain as `NEXTAUTH_URL`.
4. Deploy.
5. Vercel Cron automatically calls `/api/cron/refresh-tokens` and `/api/cron/cleanup` daily using `vercel.json`.

## Stripe

1. Create monthly subscription prices for Pro and Agency.
2. Put the price IDs into `STRIPE_PRICE_PRO` and `STRIPE_PRICE_AGENCY`.
3. Add a webhook endpoint pointing to:

```text
https://your-domain.com/api/stripe/webhook
```

Subscribe to:

- `checkout.session.completed`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`

## Meta

Configure the webhook callback URL:

```text
https://your-domain.com/api/webhook
```

Use `WEBHOOK_VERIFY_TOKEN` as the verify token.
