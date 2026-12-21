# Redis & BullMQ Removal — Architecture Trade-offs & Future Migration Guide

## Why Redis and BullMQ Were Removed

This application originally used **BullMQ + Upstash Redis** (`500,000` commands/month free tier) with a separate persistent Node worker (`worker/dm-worker.ts`).

Two production issues occurred because of that setup for a single-user, single-account deployment:

1. **Idle command exhaustion on Upstash:**
   BullMQ's `Worker` defaults (`drainDelay: 5s`, `stalledInterval: 30s`) plus the 30-second worker heartbeat (`SET health:worker:dm`) issue ~40,320 Redis commands per day (~1.21M/month) even with zero incoming Instagram traffic.
2. **Database flood on quota error:**
   Once Upstash hit 500k commands and started returning `ERR max requests limit exceeded`, BullMQ treated that reply as a non-connection error (`isNotConnectionError === true`), skipped its 15s `runRetryDelay`, and emitted `"error"` in a tight loop. Every error event wrote a row to Neon Postgres `OperationalEvent`, filling the table with ~1.2M records.

Since this instance serves a single account with low traffic, Redis and a separate 24/7 worker were replaced with **Next.js `after()` + Postgres**.

---

## Current Architecture (No Redis)

- **Webhook ingestion ([`app/api/webhook/route.ts`](../app/api/webhook/route.ts)):**
  Validates the Meta signature, saves `WebhookEvent`, schedules DM processing inside Next.js `after()` (`next/server`), and immediately returns `200 OK` to Meta.
- **DM execution ([`lib/dm/processor.ts`](../lib/dm/processor.ts)):**
  Runs `processCommentEvent`, `processPostbackEvent`, and `processReelShareEvent` directly in the web app process after the response is sent. Unexpected errors are recorded in `OperationalEvent`.
- **Hourly rate limiting ([`lib/utils/rate-limiter.ts`](../lib/utils/rate-limiter.ts)):**
  Enforces the 190 DMs/hour cap per Instagram account by counting `DmLog` rows (`SENT` / `WELCOME_SENT`) from the trailing 1 hour in Postgres.

---

## Known Trade-offs (To Address Before Scaling)

| Area | Current Behavior (No Redis) | Trade-off / Risk | When It Matters |
|---|---|---|---|
| **Automatic retries** | `after()` executes each event once. | If Meta's Graph API returns a transient `5xx` or network error, the `DmLog` row is marked `FAILED` instead of automatically retrying at `5m / 15m / 45m`. You must manually re-trigger via the `/fallback` UI. | When Meta API reliability matters or you cannot monitor failed logs. |
| **Rate-limit requeueing** | If an account hits 190 DMs/hour, extra comments are marked `SKIPPED_RATE_LIMIT` immediately. | No delayed 30-minute retry queue (`shouldRequeue` is always `false`). | Viral posts exceeding 190 DMs/hour. |
| **Rate-limit concurrency** | `reserveDMSlot()` counts `DmLog` rows via `COUNT(*)`. | It is a soft check, not an atomic lock. Simultaneous webhooks arriving in the exact same millisecond could slightly overshoot 190 if bursts occur. | High concurrency or multi-worker setups. |
| **Serverless execution lifetime** | `after()` runs inside the `/api/webhook` serverless invocation (`maxDuration = 60`). | On serverless platforms (AWS Amplify SSR / Vercel), if a single webhook batch contains many comments or Meta responds slowly, execution is bounded by the function timeout (`maxDuration`) and freezes when the container shuts down. | Large batched webhook payloads (>20–30 comments in one request). |
| **In-flight crash durability** | Jobs live in memory during `after()`. | If the container crashes or gets killed mid-`after()`, the `WebhookEvent` is already `PROCESSED` and the `DmLog` stays `PENDING` or missing until recovered via `/fallback`. | High-availability / zero-drop SLA requirements. |

---

## How to Re-Introduce a Queue in the Future (Scale-Up Plan)

Do **not** re-enable BullMQ on a command-capped serverless Redis (like Upstash Free). When scaling to multiple tenants or viral post volumes, choose one of:

1. **AWS SQS + Lambda / Worker (Best if staying on AWS Amplify):**
   - Push webhook payloads to an **Amazon SQS** queue (pay-per-use, no idle polling cost, native visibility timeout + dead-letter queue + exponential backoff).
   - Trigger an AWS Lambda consumer from SQS, and move rate-limit counters to DynamoDB atomic `UpdateItem` or uncapped ElastiCache/Valkey.
2. **BullMQ + Uncapped Redis (Railway / Render / ElastiCache / VPS):**
   - Restore BullMQ only with an uncapped Redis instance (no per-command quota).
   - Add deduplication/throttling around `worker.on("error")` and pause the worker on persistent Redis errors so `OperationalEvent` can never be flooded again.
3. **Postgres Queue (`pg-boss`) with Event-Driven Workers:**
   - Avoid 5-second polling loops against Neon Free Tier (which burns Neon compute hours). Only use a Postgres queue with a dedicated always-on Postgres or long-interval cron.
