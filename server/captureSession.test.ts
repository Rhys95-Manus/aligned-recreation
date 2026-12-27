import { describe, expect, it, vi } from 'vitest';
import { createCaptureSession, MAX_CAPTURE_DURATION_MS, MAX_CAPTURE_REPS } from '../client/src/lib/captureSession';

const startSession = (reps = 1, now = 1_000) => {
  const session = createCaptureSession();
  session.selectReps(reps);
  session.setReady();
  const id = session.beginCountdown()!;
  expect(session.beginCapture(id, now)).toBe(true);
  return { session, id, now };
};

describe('canonical capture session (F05/F31)', () => {
  it('exposes the current state synchronously without a React render', () => {
    const changed = vi.fn();
    const session = createCaptureSession(changed);
    expect(session.getSnapshot()).toEqual({
      phase: 'idle', captureId: 0, selectedReps: 1, currentRep: 1,
      completedReps: [], boundaries: [], startedAt: null,
    });
    expect(changed).not.toHaveBeenCalled();
    session.setReady();
    const id = session.beginCountdown();
    expect(id).toBe(1);
    expect(session.getSnapshot().phase).toBe('countdown');
    expect(changed.mock.calls.at(-1)?.[0]).toEqual(session.getSnapshot());
    expect(session.beginCapture(id!, 0)).toBe(true);
    expect(session.getSnapshot().startedAt).toBe(0);
    expect(session.completeRep(0, 0, 1)).toEqual({ accepted: true, isFinal: true, repNumber: 1, boundary: { start: 0, end: 0 } });
    expect(session.getSnapshot().completedReps).toEqual([1]);
  });

  it('runs three ordered repetitions and finalizes once per capture ID', () => {
    const { session, id, now } = startSession(3);
    const finished = vi.fn();
    const finish = (captureId: number) => { if (session.finish(captureId)) finished(captureId); };
    expect(session.completeRep(0, 9, now)).toEqual({ accepted: true, isFinal: false, repNumber: 1, boundary: { start: 0, end: 9 } });
    expect(session.getSnapshot().currentRep).toBe(2);
    expect(session.completeRep(10, 19, now + 1).repNumber).toBe(2);
    expect(session.getSnapshot().currentRep).toBe(3);
    expect(session.completeRep(20, 29, now + 2).isFinal).toBe(true);
    expect(session.getSnapshot()).toMatchObject({ currentRep: 3, completedReps: [1, 2, 3], boundaries: [{ start: 0, end: 9 }, { start: 10, end: 19 }, { start: 20, end: 29 }] });
    expect(session.shouldStop(now + 2)).toBe(true);
    expect(session.completeRep(30, 39, now + 3).accepted).toBe(false);
    finish(id); finish(id); finish(id);
    expect(finished).toHaveBeenCalledTimes(1);
    session.setReady();
    const nextId = session.beginCountdown()!;
    expect(nextId).toBeGreaterThan(id);
    expect(session.getSnapshot()).toMatchObject({ currentRep: 1, completedReps: [], boundaries: [], startedAt: null });
    expect(session.beginCapture(id, now + 4)).toBe(false);
    finish(id);
    expect(session.beginCapture(nextId, now + 4)).toBe(true);
    finish(nextId); finish(nextId);
    expect(finished.mock.calls).toEqual([[id], [nextId]]);
  });

  it('rejects invalid transitions, duplicate callbacks and target changes while active', () => {
    const changed = vi.fn();
    const session = createCaptureSession(changed);
    expect(session.beginCountdown()).toBeNull();
    expect(session.beginCapture(0, 0)).toBe(false);
    expect(session.finish(0)).toBe(false);
    expect(session.completeRep(0, 1, 0).accepted).toBe(false);
    session.selectReps(3);
    session.setReady();
    const id = session.beginCountdown()!;
    const calls = changed.mock.calls.length;
    session.setReady();
    expect(session.selectReps(50)).toBe(3);
    expect(session.beginCountdown()).toBeNull();
    expect(session.completeRep(0, 1, 0).accepted).toBe(false);
    expect(changed).toHaveBeenCalledTimes(calls);
    expect(session.beginCapture(id, NaN)).toBe(false);
    expect(session.beginCapture(id, Infinity)).toBe(false);
    expect(session.beginCapture(id, 0)).toBe(true);
    expect(session.beginCapture(id, 1)).toBe(false);
    session.setReady();
    expect(session.selectReps(1)).toBe(3);
    expect(session.getSnapshot().phase).toBe('capturing');
    expect(session.completeRep(0, 2, 1).accepted).toBe(true);
    const afterRep = changed.mock.calls.length;
    expect(session.completeRep(0, 2, 2).accepted).toBe(false);
    expect(session.completeRep(2, 4, 2).accepted).toBe(false);
    expect(session.completeRep(1, 4, 2).accepted).toBe(false);
    expect(changed).toHaveBeenCalledTimes(afterRep);
    expect(session.finish(id)).toBe(true);
    expect(session.completeRep(3, 4, 2).accepted).toBe(false);
    expect(session.beginCountdown()).toBeNull();
    expect(session.finish(id)).toBe(false);
  });

  it.each([
    [0, 1], [-100, 1], [1.99, 1], [3.8, 3], [50, 50], [51, 50], [1e9, 50],
    ['4', 4], ['7.9', 7], ['100', 50], [NaN, 1], [Infinity, 1], [-Infinity, 1],
    [undefined, 1], [null, 1], ['', 1], ['nonsense', 1], [{}, 1], [true, 1],
  ])('normalizes repetition input %j to %i', (input, expected) => {
    const session = createCaptureSession();
    expect(session.selectReps(input)).toBe(expected);
    expect(session.getSnapshot().selectedReps).toBe(expected);
    session.setReady();
    expect(session.selectReps(input)).toBe(expected);
  });

  it('never accepts more than 50 repetitions even with an oversized target', () => {
    const { session, now } = startSession(10_000);
    expect(session.getSnapshot().selectedReps).toBe(MAX_CAPTURE_REPS);
    for (let rep = 0; rep < MAX_CAPTURE_REPS; rep += 1) {
      expect(session.completeRep(rep, rep, now)).toMatchObject({ accepted: true, repNumber: rep + 1, isFinal: rep === MAX_CAPTURE_REPS - 1 });
    }
    expect(session.completeRep(50, 50, now).accepted).toBe(false);
    expect(session.getSnapshot().currentRep).toBe(50);
    expect(session.getSnapshot().completedReps).toHaveLength(50);
  });

  it.each([[-1, 2], [3, 2], [0.5, 2], [0, 2.5], [NaN, 2], [0, Infinity], [0, NaN], [Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 1]])('rejects invalid inclusive frame boundaries %s..%s', (start, end) => {
    const { session, now } = startSession(3);
    const before = session.getSnapshot();
    expect(session.completeRep(start, end, now).accepted).toBe(false);
    expect(session.getSnapshot()).toEqual(before);
  });

  it('stops exactly at the duration bound and rejects expired/infinite timestamps', () => {
    const session = createCaptureSession();
    expect(session.remainingMs(0)).toBe(MAX_CAPTURE_DURATION_MS);
    expect(session.shouldStop(1e9)).toBe(false);
    session.selectReps(3); session.setReady();
    const id = session.beginCountdown()!;
    expect(session.shouldStop(1e9)).toBe(false);
    session.beginCapture(id, 10_000);
    expect(session.remainingMs(10_000)).toBe(120_000);
    expect(session.remainingMs(129_999)).toBe(1);
    expect(session.shouldStop(129_999)).toBe(false);
    expect(session.completeRep(0, 1, 129_999).accepted).toBe(true);
    expect(session.shouldStop(130_000)).toBe(true);
    expect(session.remainingMs(130_000)).toBe(0);
    expect(session.remainingMs(999_999)).toBe(0);
    expect(session.completeRep(2, 3, 130_000).accepted).toBe(false);
    expect(session.completeRep(2, 3, NaN).accepted).toBe(false);
    expect(session.completeRep(2, 3, Infinity).accepted).toBe(false);
    expect(session.finish(id)).toBe(true);
    expect(session.shouldStop(130_000)).toBe(false);
  });

  it('uses the default wall clock for completeRep when no explicit time is passed', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(120_000);
    try {
      const { session } = startSession(1, 0);
      expect(session.completeRep(0, 1).accepted).toBe(false);
    } finally { clock.mockRestore(); }
  });

  it('reset clears capture data, retains selection and invalidates old IDs', () => {
    const { session, id, now } = startSession(3);
    session.completeRep(0, 9, now);
    session.reset();
    expect(session.getSnapshot()).toEqual({ phase: 'idle', captureId: id + 1, selectedReps: 3, currentRep: 1, completedReps: [], boundaries: [], startedAt: null });
    expect(session.finish(id)).toBe(false);
    expect(session.finish(session.getSnapshot().captureId)).toBe(false);
    expect(session.beginCapture(id, now)).toBe(false);
    session.setReady();
    const next = session.beginCountdown()!;
    expect(next).toBeGreaterThan(id);
    expect(session.beginCapture(id, now)).toBe(false);
    expect(session.finish(id)).toBe(false);
    expect(session.beginCapture(next, now)).toBe(true);
    expect(session.finish(next)).toBe(true);
    expect(session.finish(next)).toBe(false);
  });

  it('permits exactly one countdown cancellation and rejects late beginCapture', () => {
    const session = createCaptureSession(); session.setReady();
    const id = session.beginCountdown()!;
    expect(session.finish(id)).toBe(true);
    expect(session.finish(id)).toBe(false);
    expect(session.beginCapture(id, 0)).toBe(false);
  });

  it('does not expose mutable canonical arrays through snapshots or callbacks', () => {
    const session = createCaptureSession(snapshot => {
      snapshot.phase = 'idle';
      snapshot.completedReps.push(999);
      snapshot.boundaries.push({ start: 999, end: 999 });
    });
    session.setReady();
    const id = session.beginCountdown()!;
    session.beginCapture(id, 0);
    const rep = session.completeRep(0, 9, 1);
    rep.boundary!.end = 999;
    const snapshot = session.getSnapshot();
    snapshot.completedReps.push(999);
    snapshot.boundaries[0].end = 999;
    expect(session.getSnapshot()).toMatchObject({ phase: 'capturing', completedReps: [1], boundaries: [{ start: 0, end: 9 }] });
  });
});
