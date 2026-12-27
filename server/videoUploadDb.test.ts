import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { sessions } from "../drizzle/schema";
import { updateSessionVideo } from "./db";

const mocks = vi.hoisted(() => {
  const where = vi.fn();
  const set = vi.fn(() => ({ where }));
  const update = vi.fn(() => ({ set }));
  return { where, set, update, drizzle: vi.fn(() => ({ update })) };
});

vi.mock("drizzle-orm/mysql2", () => ({ drizzle: mocks.drizzle }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", "mysql://test.invalid/never-connected");
  mocks.where.mockResolvedValue([{ affectedRows: 1 }]);
});

afterAll(() => vi.unstubAllEnvs());

describe("updateSessionVideo atomic association (F01)", () => {
  it("updates only the given session AND owner in a single statement", async () => {
    await expect(updateSessionVideo(7, 42, "/video.mp4", "sessions/42/7.mp4")).resolves.toBe(true);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledWith(sessions);
    expect(mocks.set).toHaveBeenCalledTimes(1);
    expect(mocks.set).toHaveBeenCalledWith({ videoUrl: "/video.mp4", videoKey: "sessions/42/7.mp4" });
    const predicate = new MySqlDialect().sqlToQuery(mocks.where.mock.calls[0][0]);
    expect(predicate.sql).toBe("(`sessions`.`id` = ? and `sessions`.`userId` = ?)");
    expect(predicate.params).toEqual([7, 42]);
    expect(mocks.where).toHaveBeenCalledTimes(1);
  });

  it.each([0, 2])("does not claim success when affectedRows is %i", async affectedRows => {
    mocks.where.mockResolvedValue([{ affectedRows }]);
    await expect(updateSessionVideo(7, 42, "/video.mp4", "sessions/42/7.mp4")).resolves.toBe(false);
  });

  it("propagates database errors so the endpoint can attempt cleanup", async () => {
    mocks.where.mockRejectedValue(new Error("write failed"));
    await expect(updateSessionVideo(7, 42, "/video.mp4", "sessions/42/7.mp4")).rejects.toThrow("write failed");
  });
});
