import { UnrecoverableError } from "bullmq";
import { prisma } from "@/lib/db/client";
import {
  MetaApiError,
  PermissionError,
  TokenExpiredError,
  type GenericTemplateElement,
} from "@/lib/meta/client";
import { renderMessageWithTracking } from "@/lib/tracking/message";

export type CardPayload = {
  title: string;
  subtitle?: string;
  imageUrl?: string;
  buttons?: Array<{ type: "web_url"; title: string; url: string }>;
};

export function buildTemplateElements(
  cards: CardPayload[],
  commenterName: string | undefined,
  trackedLinks: Array<{ slug: string; destinationUrl: string }>
): GenericTemplateElement[] {
  return cards.map((card) => ({
    title: renderMessageWithTracking({ message: card.title, commenterName, trackedLinks }),
    subtitle: card.subtitle
      ? renderMessageWithTracking({ message: card.subtitle, commenterName, trackedLinks })
      : undefined,
    imageUrl: card.imageUrl,
    buttons: card.buttons,
  }));
}

export function formatError(error: unknown): string {
  if (error instanceof MetaApiError) {
    return `Meta API Error ${error.code}: ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Unknown error";
}

/**
 * Permanent Meta errors (expired token, missing permission) never succeed on
 * retry, so tell BullMQ to stop instead of burning the 3-attempt backoff.
 */
export function toJobError(error: unknown): unknown {
  if (error instanceof TokenExpiredError || error instanceof PermissionError) {
    return new UnrecoverableError(formatError(error));
  }
  return error;
}

/** Flags an account as needing reconnection so the UI can surface it. */
export async function flagAccountIfTokenInvalid(
  instagramAccountId: string,
  error: unknown
): Promise<void> {
  if (!(error instanceof TokenExpiredError)) return;
  await prisma.instagramAccount
    .updateMany({
      where: { id: instagramAccountId },
      data: { tokenExpiresAt: new Date(), webhookSubscribed: false },
    })
    .catch(() => undefined);
}

export function pickRandom<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}
