import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storageDelete, storagePut } from "./storage";

vi.mock("./_core/env", () => ({
  ENV: { forgeApiUrl: "https://storage.example.test/proxy/", forgeApiKey: "test-proxy-token" },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("video upload storage proxy (F01)", () => {
  it("preserves the existing authenticated proxy upload convention", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ url: "/manus-storage/sessions/42/7.mp4" }), { status: 200 }));
    await expect(storagePut("/sessions/42/7.mp4", Buffer.from("test"), "video/mp4"))
      .resolves.toEqual({ key: "sessions/42/7.mp4", url: "/manus-storage/sessions/42/7.mp4" });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url.toString()).toBe("https://storage.example.test/proxy/v1/storage/upload?path=sessions%2F42%2F7.mp4");
    expect(options.method).toBe("POST");
    expect(options.headers).toEqual({ Authorization: "Bearer test-proxy-token" });
    expect(options.body).toBeInstanceOf(FormData);
  });

  it("surfaces upload proxy failures", async () => {
    fetchMock.mockResolvedValue(new Response("proxy denied", { status: 403, statusText: "Forbidden" }));
    await expect(storagePut("sessions/42/7.mp4", Buffer.from("test"), "video/mp4"))
      .rejects.toThrow("Storage upload failed (403 Forbidden): proxy denied");
  });

  it("fails explicitly instead of inventing a delete endpoint or claiming physical cleanup", async () => {
    await expect(storageDelete("sessions/42/7-new.mp4"))
      .rejects.toThrow("Storage cleanup unavailable: the managed storage proxy does not expose object deletion");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
