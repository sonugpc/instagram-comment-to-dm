import { describe, expect, it } from "vitest";
import { parseReelShareEvents } from "../lib/meta/webhook";

const base = {
  object: "instagram",
  entry: [
    {
      id: "biz_1",
      time: 1,
      messaging: [
        {
          sender: { id: "user_9" },
          recipient: { id: "biz_1" },
          message: {
            mid: "mid_abc",
            attachments: [
              {
                type: "ig_reel",
                payload: { reel_video_id: "reel_77", url: "https://cdn/x", title: "t" },
              },
            ],
          },
        },
      ],
    },
  ],
};

describe("parseReelShareEvents", () => {
  it("parses a reel shared with the business account", () => {
    expect(parseReelShareEvents(base)).toEqual([
      {
        instagramAccountId: "biz_1",
        senderIgsid: "user_9",
        messageId: "mid_abc",
        reelId: "reel_77",
        reelUrl: "https://cdn/x",
        reelTitle: "t",
      },
    ]);
  });

  it("ignores echoes and messages the business sent itself", () => {
    const echo = structuredClone(base);
    echo.entry[0].messaging[0].message = { ...echo.entry[0].messaging[0].message, is_echo: true } as never;
    expect(parseReelShareEvents(echo)).toHaveLength(0);

    const self = structuredClone(base);
    self.entry[0].messaging[0].sender.id = "biz_1";
    expect(parseReelShareEvents(self)).toHaveLength(0);
  });

  it("ignores plain text messages and non-instagram objects", () => {
    const text = structuredClone(base);
    text.entry[0].messaging[0].message = { mid: "m", text: "hi" } as never;
    expect(parseReelShareEvents(text)).toHaveLength(0);
    expect(parseReelShareEvents({ ...base, object: "page" })).toHaveLength(0);
  });
});
