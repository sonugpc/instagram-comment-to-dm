import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getEncryptionKeyHex } from "@/lib/env";
import { MetaApiError, requestPublishingGraph } from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";

const mediaUrl = z.url({ protocol: /^https$/ }).max(4096).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password;
});
const caption = z.string().max(2200).optional();
const createRequest = z.union([
  z.strictObject({ type: z.literal("post"), imageUrl: mediaUrl, caption }),
  z.strictObject({ type: z.literal("reel"), videoUrl: mediaUrl, caption }),
  z.strictObject({ type: z.literal("story"), imageUrl: mediaUrl }),
  z.strictObject({ type: z.literal("story"), videoUrl: mediaUrl }),
]);
const containerHandle = z.string().regex(/^\d{1,32}\.\d{13}\.[a-f0-9]{64}$/);
const carouselRequest = z.union([
  z.strictObject({ type: z.literal("carousel-item"), imageUrl: mediaUrl }),
  z.strictObject({ type: z.literal("carousel-item"), videoUrl: mediaUrl }),
  z.strictObject({ type: z.literal("carousel"), children: z.array(containerHandle).min(2).max(20), caption }),
]);
const publishRequest = z.strictObject({ container: containerHandle });
const graphId = z.string().regex(/^\d{1,32}$/);
const containerLifetimeMs = 24 * 60 * 60 * 1000;
const metaErrorHints: Record<number, string> = {
  10: "Instagram denied access. Authorize publishing again on the same account and verify the app has instagram_business_content_publish.",
  190: "Instagram rejected the access token. Authorize publishing again on the same account.",
  200: "Instagram denied access. Authorize publishing again on the same account and verify the app has instagram_business_content_publish.",
  352: "Instagram does not support this video format. Try an MP4 encoded with H.264.",
  9004: "Instagram did not accept the media type. Check that the URL serves the actual photo or video, not a web page.",
  9007: "Instagram could not find the prepared media. Check the existing container status before preparing it again.",
  80002: "Instagram rate-limited this account. Wait before checking status or retrying.",
};

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function equal(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function getMediaFields(input: z.infer<typeof createRequest>): Record<string, string> {
  if (input.type === "story") {
    return {
      media_type: "STORIES",
      ...("imageUrl" in input ? { image_url: input.imageUrl } : { video_url: input.videoUrl }),
    };
  }
  return {
    ...("imageUrl" in input
      ? { image_url: input.imageUrl }
      : { media_type: "REELS", video_url: input.videoUrl }),
    ...(input.caption ? { caption: input.caption } : {}),
  };
}

type PublishingAccount = {
  id: string;
  workspaceId: string;
  instagramId: string;
  accessToken: string;
  tokenExpiresAt: Date | null;
};

export async function handleInstagramPublishing(
  request: Request,
  authorize: () => Promise<{ account: PublishingAccount; scope: string } | Response>,
  allowCarousel = false,
) {
  let stage = "authorize request";
  try {
    const authorization = await authorize();
    if (authorization instanceof Response) return authorization;
    const { account, scope } = authorization;

    const isStatus = request.method === "GET";
    const body = isStatus
      ? { container: new URL(request.url).searchParams.get("container") }
      : await request.json().catch(() => null);
    const publish = publishRequest.safeParse(body);
    const create = createRequest.safeParse(body);
    const carousel = allowCarousel ? carouselRequest.safeParse(body) : null;
    if (!publish.success && (isStatus || (!create.success && !carousel?.success))) {
      return reply({ error: "Invalid publishing request" }, 400);
    }

    if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now()) {
      return reply({ error: "Reconnect the configured Instagram account" }, 409);
    }

    const instagramId = graphId.parse(account.instagramId);
    const accessToken = decryptToken(account.accessToken);
    const sign = (payload: string) =>
      createHmac("sha256", Buffer.from(getEncryptionKeyHex(), "hex"))
        .update(JSON.stringify(["instagram-publish", account.workspaceId, account.id, instagramId, scope, payload]))
        .digest("hex");

    function readContainer(handle: string) {
      const [id, expiresAt, signature] = handle.split(".");
      if (!equal(signature, sign(`${id}.${expiresAt}`))) return null;
      return { id, expired: Number(expiresAt) <= Date.now() };
    }

    if (publish.success) {
      const container = readContainer(publish.data.container);
      if (!container) return reply({ error: "Invalid publishing container" }, 400);
      if (container.expired) return reply({ error: "Publishing container expired" }, 410);
      const { id } = container;

      stage = "check container status";
      const { status_code: status } = await requestPublishingGraph<{ status_code: string }>(
        accessToken,
        `${id}?fields=status_code`,
      );
      if (isStatus) return reply({ status });
      if (status !== "FINISHED") {
        return reply({ error: "Container is not publishable", status }, 409);
      }
      stage = "look up Instagram account";
      const profile = await requestPublishingGraph<{ id: string }>(accessToken, "me?fields=id");
      stage = "publish media";
      const result = await requestPublishingGraph<{ id: string }>(
        accessToken,
        `${graphId.parse(profile.id)}/media_publish`,
        { creation_id: id },
      );
      return reply({ mediaId: graphId.parse(result.id) }, 201);
    }

    let fields: Record<string, string | boolean>;
    if (create.success) {
      fields = getMediaFields(create.data);
    } else if (carousel?.success && carousel.data.type === "carousel-item") {
      fields = "imageUrl" in carousel.data
        ? { image_url: carousel.data.imageUrl, is_carousel_item: true }
        : { video_url: carousel.data.videoUrl, media_type: "VIDEO", is_carousel_item: true };
    } else if (carousel?.success && carousel.data.type === "carousel") {
      const children = carousel.data.children.map(readContainer);
      if (children.some((child) => !child || child.expired)) {
        return reply({ error: "Invalid or expired carousel item" }, 400);
      }
      fields = {
        media_type: "CAROUSEL",
        children: children.map((child) => child?.id).join(","),
        ...(carousel.data.caption ? { caption: carousel.data.caption } : {}),
      };
    } else {
      return reply({ error: "Invalid publishing request" }, 400);
    }
    stage = "look up Instagram account";
    const profile = await requestPublishingGraph<{ id: string }>(accessToken, "me?fields=id");
    stage = "prepare media";
    const result = await requestPublishingGraph<{ id: string }>(
      accessToken,
      `${graphId.parse(profile.id)}/media`,
      fields,
    );
    const payload = `${graphId.parse(result.id)}.${Date.now() + containerLifetimeMs}`;
    return reply({ container: `${payload}.${sign(payload)}` }, 202);
  } catch (error) {
    if (error instanceof MetaApiError) {
      const hint = metaErrorHints[error.code] ?? (error.code === 100 ? "Instagram rejected a request parameter." : "");
      const reference = error.fbTraceId && /^[\w-]{1,128}$/.test(error.fbTraceId) ? error.fbTraceId : undefined;
      const code = error.subcode === undefined ? String(error.code) : `${error.code}/${error.subcode}`;
      return reply({
        error: `Failed to ${stage} (Meta ${code}).${hint ? ` ${hint}` : ""}`,
        stage,
        metaCode: error.code,
        metaSubcode: error.subcode,
        metaTraceId: reference,
      }, 502);
    }
    return reply({ error: "Instagram publishing request could not be completed" }, 502);
  }
}
