import { describe, expect, it } from "vitest";
import type { ServerChatEvent } from "@myllama/core";
import { RunningAnswer } from "./chat/running.ts";

describe("answers that outlive the page (M33)", () => {
  it("keep their events for a later follower, merged, and send what comes after", async () => {
    const r = new RunningAnswer("c1", "n1");
    await r.emit({ type: "text_delta", text: "Hel" });
    await r.emit({ type: "text_delta", text: "lo" });
    await r.emit({ type: "thinking_delta", text: "hm" });
    const got: ServerChatEvent[] = [];
    const gone = new AbortController();
    const following = r.follow((e) => void got.push(e), gone.signal);
    await new Promise((res) => setTimeout(res, 5));
    expect(got).toEqual([
      { type: "text_delta", text: "Hello" },
      { type: "thinking_delta", text: "hm" },
    ]);
    await r.emit({ type: "text_delta", text: "!" });
    expect(got.at(-1)).toEqual({ type: "text_delta", text: "!" });
    r.finish();
    await following;
    // a follower who leaves doesn't stop it; a late one gets everything
    const late: ServerChatEvent[] = [];
    await r.follow((e) => void late.push(e), new AbortController().signal);
    expect(late).toEqual([
      { type: "text_delta", text: "Hello" },
      { type: "thinking_delta", text: "hm" },
      { type: "text_delta", text: "!" },
    ]);
  });

  it("lose nothing that happens while a new follower catches up", async () => {
    const r = new RunningAnswer("c1", "n3");
    await r.emit({ type: "text_delta", text: "a" });
    const got: string[] = [];
    // a slow follower: while it writes the past, more happens
    const f = r.follow(async (e) => {
      got.push(e.type === "text_delta" ? e.text : e.type);
      await new Promise((res) => setTimeout(res, 5));
    }, new AbortController().signal);
    await r.emit({ type: "thinking_delta", text: "t" });
    await r.emit({ type: "text_delta", text: "b" });
    r.finish();
    await f;
    expect(got).toEqual(["a", "thinking_delta", "b"]);
  });

  it("stop following when the follower leaves, while the answer goes on", async () => {
    const r = new RunningAnswer("c1", "n2");
    const gone = new AbortController();
    const got: ServerChatEvent[] = [];
    const f = r.follow((e) => void got.push(e), gone.signal);
    gone.abort();
    await f;
    await r.emit({ type: "text_delta", text: "later" });
    expect(got).toEqual([]);
    expect(r.abort.signal.aborted).toBe(false);
  });
});
