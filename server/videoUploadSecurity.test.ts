import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import { getSessionById, updateSessionVideo } from "./db";
import { storageDelete, storagePut } from "./storage";
import type { TrpcContext } from "./_core/context";
import type { Session } from "../drizzle/schema";

vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<typeof import("./db")>()),
  getSessionById: vi.fn(),
  updateSessionVideo: vi.fn(),
}));

vi.mock("./storage", () => ({
  storagePut: vi.fn(),
  storageDelete: vi.fn(),
}));

const input = {
  sessionId: 7,
  videoBase64: Buffer.from("test video").toString("base64"),
  mimeType: "video/mp4",
};
// Use a different returned key to ensure association/rollback use the stored key.
const uploaded = { key: "sessions/42/7-stored.mp4", url: "/manus-storage/sessions/42/7-stored.mp4" };
const ownedSession: Session = {
  id: 7,
  userId: 42,
  clientId: "test-session",
  motionName: "Test motion",
  duration: "1.0",
  frameCount: 30,
  overallScore: 0,
  detailedAnalysis: null,
  videoUrl: "/manus-storage/prior-video.mp4",
  videoKey: "prior-video.mp4",
  createdAt: new Date(),
};

function context(authenticated = true): TrpcContext {
  return {
    user: authenticated ? {
      id: 42,
      openId: "upload-owner",
      email: "owner@example.test",
      name: "Upload Owner",
      loginMethod: "manus",
      role: "user",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    } : null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: vi.fn() } as unknown as TrpcContext["res"],
  };
}

const lookup = vi.mocked(getSessionById);
const update = vi.mocked(updateSessionVideo);
const put = vi.mocked(storagePut);
const remove = vi.mocked(storageDelete);

beforeEach(() => {
  vi.resetAllMocks();
  lookup.mockResolvedValue(ownedSession);
  update.mockResolvedValue(true);
  put.mockResolvedValue(uploaded);
  remove.mockResolvedValue(undefined);
});

afterEach(() => vi.restoreAllMocks());

describe("sessions.uploadVideo ownership and rollback (F01)", () => {
  it("rejects a foreign session ID before upload using the ownership-aware lookup", async () => {
    const foreignSession = { ...ownedSession, userId: 99 };
    lookup.mockImplementation(async (sessionId, userId) =>
      foreignSession.id === sessionId && foreignSession.userId === userId ? foreignSession : null
    );

    await expect(appRouter.createCaller(context()).sessions.uploadVideo(input))
      .rejects.toMatchObject({ code: "NOT_FOUND", message: "Session not found" });
    expect(lookup).toHaveBeenCalledWith(7, 42);
    expect(put).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("also rejects a mismatched owner returned by the lookup before upload", async () => {
    lookup.mockResolvedValue({ ...ownedSession, userId: 99 });
    await expect(appRouter.createCaller(context()).sessions.uploadVideo(input))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(put).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("rejects a missing session before upload with the same non-disclosing error", async () => {
    lookup.mockResolvedValue(null);
    await expect(appRouter.createCaller(context()).sessions.uploadVideo(input))
      .rejects.toMatchObject({ code: "NOT_FOUND", message: "Session not found" });
    expect(put).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated requests before lookup or any storage work", async () => {
    await expect(appRouter.createCaller(context(false)).sessions.uploadVideo(input))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(lookup).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("fails closed if ownership lookup throws", async () => {
    lookup.mockRejectedValue(new Error("database unavailable"));
    await expect(appRouter.createCaller(context()).sessions.uploadVideo(input))
      .rejects.toThrow("database unavailable");
    expect(put).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("uploads only after authorization and returns success only after owned association", async () => {
    await expect(appRouter.createCaller(context()).sessions.uploadVideo(input)).resolves.toEqual(uploaded);
    expect(lookup).toHaveBeenCalledWith(7, 42);
    expect(put).toHaveBeenCalledWith(
      expect.stringMatching(/^sessions\/42\/7-[\w-]{8}\.mp4$/),
      Buffer.from("test video"),
      "video/mp4"
    );
    expect(update).toHaveBeenCalledWith(7, 42, uploaded.url, uploaded.key);
    expect(lookup.mock.invocationCallOrder[0]).toBeLessThan(put.mock.invocationCallOrder[0]);
    expect(put.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("does not associate or delete if upload itself fails", async () => {
    put.mockRejectedValue(new Error("upload failed"));
    await expect(appRouter.createCaller(context()).sessions.uploadVideo(input)).rejects.toThrow("upload failed");
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("cleans up the newly uploaded object when the atomic update affects zero rows", async () => {
    update.mockResolvedValue(false);
    await expect(appRouter.createCaller(context()).sessions.uploadVideo(input))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(update).toHaveBeenCalledWith(7, 42, uploaded.url, uploaded.key);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(uploaded.key);
    expect(remove).not.toHaveBeenCalledWith(ownedSession.videoKey);
    expect(update.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]);
  });

  it("cleans up the newly uploaded object when the atomic update throws", async () => {
    const associationError = new Error("write failed");
    update.mockRejectedValue(associationError);
    await expect(appRouter.createCaller(context()).sessions.uploadVideo(input)).rejects.toThrow("write failed");
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(uploaded.key);
    expect(remove).not.toHaveBeenCalledWith(ownedSession.videoKey);
  });

  it.each(["zero rows", "thrown update"])("surfaces and logs cleanup failure after %s without returning success", async mode => {
    const associationError = new Error("write failed");
    if (mode === "zero rows") update.mockResolvedValue(false);
    else update.mockRejectedValue(associationError);
    const cleanupError = new Error("delete unavailable");
    remove.mockRejectedValue(cleanupError);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(appRouter.createCaller(context()).sessions.uploadVideo(input))
      .rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: "Video association failed and storage cleanup failed; operator cleanup is required",
      });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(uploaded.key);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[VideoUpload] Failed to clean up unassociated video",
      expect.objectContaining({ userId: 42, sessionId: 7, key: uploaded.key, cleanupError })
    );
    const loggedError = log.mock.calls[0][1].associationError;
    if (mode === "zero rows") expect(loggedError).toMatchObject({ code: "NOT_FOUND" });
    else expect(loggedError).toBe(associationError);
  });
});
