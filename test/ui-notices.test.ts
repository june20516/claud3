import { describe, expect, it } from "vitest";
import { createNoticeChannel } from "../src/ui/notices.js";

describe("createNoticeChannel", () => {
  it("구독 전에 낸 알림은 모아 두었다가 구독하면 넘긴다", () => {
    const channel = createNoticeChannel();
    channel.publish("하나");
    const seen: string[] = [];
    channel.subscribe((text) => seen.push(text));
    channel.publish("둘");
    expect(seen).toEqual(["하나", "둘"]);
    expect(channel.drain()).toEqual([]);
  });

  it("구독을 끊은 뒤 낸 알림은 drain으로 꺼낸다(한 번만)", () => {
    const channel = createNoticeChannel();
    const seen: string[] = [];
    const unsubscribe = channel.subscribe((text) => seen.push(text));
    unsubscribe();
    channel.publish("늦은 알림");
    expect(seen).toEqual([]);
    expect(channel.drain()).toEqual(["늦은 알림"]);
    expect(channel.drain()).toEqual([]);
  });
});
