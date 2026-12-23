import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-fetch";

const URL_ = "https://client.example.com/oauth/client.json";
const answer = (status: number) => vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status })));
afterEach(() => vi.unstubAllGlobals());

describe("client metadata fetcher", () => {
  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    answer(status);
    await expect(fetchClientMetadataResource(URL_)).rejects.toThrow("redirect");
  });

  it("lets 304 Not Modified through", async () => {
    answer(304);
    expect((await fetchClientMetadataResource(URL_, { headers: { "if-none-match": '"v1"' } })).status).toBe(304);
  });

  it.each([
    "http://client.example.com/c.json",
    "https://localhost/c.json",
    "https://127.0.0.1/c.json",
    "https://[::1]/c.json",
    "https://user:pw@client.example.com/c.json",
  ])("never requests %s", async (url) => {
    answer(200);
    await expect(fetchClientMetadataResource(url)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});
