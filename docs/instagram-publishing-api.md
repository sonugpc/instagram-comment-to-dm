# Instagram publishing API

## Setup and authentication

Apply the Prisma migration with `npm run db:migrate` and generate the client with `npm run db:generate`. In **Settings → Instagram → Accounts**, select **Authorize publishing on Instagram** for the target account. The Meta app needs `instagram_business_content_publish` (Advanced Access for accounts it doesn't own or manage).

Use **Manage token → Generate token** and copy the token to your bot's secret store. Send `Authorization: Bearer <bot-token>` on every publishing request. Each token targets one connected Instagram account. It has no scheduled expiry, but rotating, revoking, or disconnecting the account invalidates it. If the separate Meta access token expires, reauthorize publishing; you don't need a new bot token.

## 1. Create a container

**POST** `/api/instagram/publish` with `Content-Type: application/json`:

| Format | JSON body |
| --- | --- |
| Single feed photo | `{"type":"post","imageUrl":"https://cdn.example.com/photo.jpg","caption":"Optional"}` |
| Reel | `{"type":"reel","videoUrl":"https://cdn.example.com/reel.mp4","caption":"Optional"}` |
| Photo Story | `{"type":"story","imageUrl":"https://cdn.example.com/story.jpg"}` |
| Video Story | `{"type":"story","videoUrl":"https://cdn.example.com/story.mp4"}` |

Use a direct HTTPS URL Meta can fetch without credentials, up to 4,096 characters. Captions are optional for feed posts and Reels, up to 2,200 characters. Stories require an Instagram Business account. Carousels are available in the dashboard's **Content** section but are not exposed by this bearer-token endpoint.

**202 Accepted:** `{"container":"<opaque-handle>"}`. Save the entire handle. It expires after 24 hours and only works with the token that created it.

## 2. Check processing status

**GET** `/api/instagram/publish?container=<url-encoded-handle>`.

**200 OK:** `{"status":"FINISHED"}`. Status values come from Meta:

- `IN_PROGRESS`: poll about once per minute.
- `FINISHED`: ready to publish.
- `ERROR` or `EXPIRED`: stop polling; this container cannot be published.
- `PUBLISHED`: already published; do not create a duplicate.

## 3. Publish

**POST** `/api/instagram/publish` with `Content-Type: application/json` and `{"container":"<opaque-handle>"}`.

**201 Created:** `{"mediaId":"<instagram-media-id>"}`. If the publish request times out, check the same container for `PUBLISHED` before retrying. Don't create a new container for the same post when the outcome is unknown.

## Publishing errors

| HTTP status | Meaning |
| --- | --- |
| `400` | Invalid request or container handle. |
| `401` | Missing, invalid, rotated, or revoked bot token. |
| `409` | Meta token expired, or the container cannot be published in its current state. The latter also returns `status`. |
| `410` | The container handle expired. |
| `502` | Publishing request could not be completed. Meta rejections include the failed `stage` and `metaCode`, plus `metaSubcode` and `metaTraceId` when available. Code `190` means the account needs to be reauthorized. |

Errors include an `error` string.

## Settings token management

These endpoints use the signed-in app session, not the bot token. Only workspace owners and admins can use them. `accountId` is the app's connected-account ID, not the Instagram Graph ID.

| Request | Successful response |
| --- | --- |
| `GET /api/instagram/publishing-token?accountId=<id>` | `200` with `{"token":"<bot-token>"}` or `{"token":null}`. |
| `POST /api/instagram/publishing-token?accountId=<id>` with `{"action":"rotate"}` | `200` with `{"token":"<new-bot-token>"}`. Generates or replaces the token. |
| Same POST with `{"action":"revoke"}` | `200` with `{"token":null}`. |

POST requires `Content-Type: application/json`. Errors include an `error` string: `400` for missing account ID or invalid action, `401` for no session, `403` for insufficient role, `404` for an account outside the workspace or not found, `415` for an unsupported content type, or `500` if the operation fails.
