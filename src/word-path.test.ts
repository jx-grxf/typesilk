import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWords } from "./words";

afterEach(() => vi.unstubAllGlobals());

describe("loadWords", () => {
  it("asks the site root for a list, so a page under /race/CODE finds it too", async () => {
    const fetch = vi.fn(async () => new Response("one\ntwo\n"));
    vi.stubGlobal("fetch", fetch);
    await loadWords("english", "1k");
    expect(fetch).toHaveBeenCalledWith("/words/english.txt");
  });
});
