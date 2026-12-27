import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, protectedProcedure, router } from "./_core/trpc";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  createSession,
  getUserSessions,
  getSessionById,
  deleteSession,
  updateSessionVideo,
  getUserSettings,
  upsertUserSettings,
  addPoints,
  getStreakData,
} from "./db";
import { storageDelete, storagePut } from "./storage";
import { nanoid } from "nanoid";

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return {
        success: true,
      } as const;
    }),
  }),

  // ─── Sessions ───────────────────────────────────────────────────
  sessions: router({
    /** List all sessions for the current user */
    list: protectedProcedure.query(async ({ ctx }) => {
      return getUserSessions(ctx.user.id);
    }),

    /** Get a single session by ID */
    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ ctx, input }) => {
        return getSessionById(input.id, ctx.user.id);
      }),

    /** Save a new analysis session */
    save: protectedProcedure
      .input(
        z.object({
          clientId: z.string(),
          motionName: z.string(),
          duration: z.string(),
          frameCount: z.number(),
          overallScore: z.number().optional().default(0),
          detailedAnalysis: z.any().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const result = await createSession({
          userId: ctx.user.id,
          clientId: input.clientId,
          motionName: input.motionName,
          duration: input.duration,
          frameCount: input.frameCount,
          overallScore: input.overallScore,
          detailedAnalysis: input.detailedAnalysis ?? null,
        });
        return result;
      }),

    /** Delete a session */
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const success = await deleteSession(input.id, ctx.user.id);
        return { success };
      }),

    /** Upload video for a session */
    uploadVideo: protectedProcedure
      .input(
        z.object({
          sessionId: z.number(),
          videoBase64: z.string(),
          mimeType: z.string().default("video/mp4"),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const session = await getSessionById(input.sessionId, ctx.user.id);
        if (!session || session.userId !== ctx.user.id) {
          // Do not disclose whether a session exists for another account.
          throw new TRPCError({ code: "NOT_FOUND", message: "Session not found" });
        }

        const ext = input.mimeType.includes("webm") ? "webm" : "mp4";
        const fileKey = `sessions/${ctx.user.id}/${input.sessionId}-${nanoid(8)}.${ext}`;
        const buffer = Buffer.from(input.videoBase64, "base64");
        const { url, key } = await storagePut(fileKey, buffer, input.mimeType);

        try {
          const associated = await updateSessionVideo(input.sessionId, ctx.user.id, url, key);
          if (!associated) {
            // Ownership or existence may have changed while the upload was running.
            throw new TRPCError({ code: "NOT_FOUND", message: "Session not found" });
          }
        } catch (associationError) {
          try {
            // Only clean up this request's newly uploaded object, never the prior video.
            await storageDelete(key);
          } catch (cleanupError) {
            console.error("[VideoUpload] Failed to clean up unassociated video", {
              userId: ctx.user.id,
              sessionId: input.sessionId,
              key,
              associationError,
              cleanupError,
            });
            throw new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: "Video association failed and storage cleanup failed; operator cleanup is required",
              cause: cleanupError,
            });
          }
          throw associationError;
        }

        return { url, key };
      }),
  }),

  // ─── Streak ────────────────────────────────────────────────────
  streak: router({
    /** Get current user's streak data */
    get: protectedProcedure.query(async ({ ctx }) => {
      return getStreakData(ctx.user.id);
    }),
  }),

  // ─── User Settings ─────────────────────────────────────────────
  settings: router({
    /** Get current user's settings */
    get: protectedProcedure.query(async ({ ctx }) => {
      const settings = await getUserSettings(ctx.user.id);
      return settings ?? { totalPoints: 0, audioEnabled: 1, preferences: null };
    }),

    /** Update user settings */
    update: protectedProcedure
      .input(
        z.object({
          totalPoints: z.number().optional(),
          audioEnabled: z.number().optional(),
          preferences: z.any().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        await upsertUserSettings(ctx.user.id, input);
        return { success: true };
      }),

    /** Add points to user's total */
    addPoints: protectedProcedure
      .input(z.object({ points: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const newTotal = await addPoints(ctx.user.id, input.points);
        return { totalPoints: newTotal };
      }),
  }),
});

export type AppRouter = typeof appRouter;
