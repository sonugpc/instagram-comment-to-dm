# CampaignCue Production Deployment

This app runs as a single Next.js service backed by PostgreSQL (Neon or AWS/RDS).  
Redis and the separate BullMQ worker have been removed for single-account simplicity — see [docs/redis-removal-tradeoffs.md](docs/redis-removal-tradeoffs.md) for details and future scale-up options.

## Required Environment Variables

Copy `.env.example` and set every value in your hosting environment:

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

## AWS Amplify (Gen 3 CLI)

Prerequisites:
- Node.js 24+
- AWS CLI v2 (`aws amplifygen3 help`)
- Authenticated session (`aws login`)

Deploy steps:
1. `aws amplifygen3 create --name campaigncue`
2. Set environment variables with `aws amplifygen3 var set KEY VALUE`
3. `aws amplifygen3 deploy` (preview) or `aws amplifygen3 deploy --env production`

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
