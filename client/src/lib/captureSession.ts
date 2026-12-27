export const MAX_CAPTURE_REPS = 50;
export const MAX_CAPTURE_DURATION_MS = 120_000;

export type CapturePhase = 'idle' | 'ready' | 'countdown' | 'capturing' | 'complete';
export interface CaptureBoundary { start: number; end: number }
export interface CaptureSnapshot {
  phase: CapturePhase;
  captureId: number;
  selectedReps: number;
  currentRep: number;
  completedReps: number[];
  boundaries: CaptureBoundary[];
  startedAt: number | null;
}
export interface CaptureRepResult {
  accepted: boolean;
  isFinal: boolean;
  repNumber: number;
  boundary?: CaptureBoundary;
}

/** Canonical synchronous capture state, independent of React render timing.
 * Times passed to beginCapture/completeRep/remainingMs/shouldStop must share a clock.
 * Boundaries are inclusive frame indices; this does not detect or score movement.
 */
export function createCaptureSession(onChange?: (snapshot: CaptureSnapshot) => void) {
  const state: CaptureSnapshot = {
    phase: 'idle', captureId: 0, selectedReps: 1, currentRep: 1,
    completedReps: [], boundaries: [], startedAt: null,
  };
  const getSnapshot = (): CaptureSnapshot => ({
    ...state,
    completedReps: [...state.completedReps],
    boundaries: state.boundaries.map(boundary => ({ ...boundary })),
  });
  const publish = () => { onChange?.(getSnapshot()); };
  const remainingMs = (now: number): number => {
    if (state.startedAt === null) return MAX_CAPTURE_DURATION_MS;
    if (!Number.isFinite(now)) return 0;
    return Math.max(0, MAX_CAPTURE_DURATION_MS - (now - state.startedAt));
  };

  return {
    getSnapshot,
    setReady(): void {
      if (state.phase !== 'idle' && state.phase !== 'complete') return;
      state.phase = 'ready';
      publish();
    },
    reset(): void {
      // Advancing the canonical ID also invalidates callbacks after an aborted capture.
      state.captureId += 1;
      state.phase = 'idle';
      state.currentRep = 1;
      state.completedReps = [];
      state.boundaries = [];
      state.startedAt = null;
      publish();
    },
    selectReps(value: unknown): number {
      if (state.phase !== 'idle' && state.phase !== 'ready') return state.selectedReps;
      const numeric = typeof value === 'number' ? value
        : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
      const selected = Number.isFinite(numeric)
        ? Math.min(MAX_CAPTURE_REPS, Math.max(1, Math.trunc(numeric))) : 1;
      if (selected !== state.selectedReps) {
        state.selectedReps = selected;
        state.currentRep = Math.min(state.completedReps.length + 1, selected);
        publish();
      }
      return state.selectedReps;
    },
    beginCountdown(): number | null {
      if (state.phase !== 'ready') return null;
      state.captureId += 1;
      state.phase = 'countdown';
      state.currentRep = 1;
      state.completedReps = [];
      state.boundaries = [];
      state.startedAt = null;
      const id = state.captureId;
      publish();
      return id;
    },
    beginCapture(id: number, now: number): boolean {
      if (state.phase !== 'countdown' || id !== state.captureId || !Number.isFinite(now)) return false;
      state.phase = 'capturing';
      state.startedAt = now;
      publish();
      return true;
    },
    completeRep(start: number, end: number, now = Date.now()): CaptureRepResult {
      const repNumber = Math.min(state.completedReps.length + 1, state.selectedReps);
      const rejected: CaptureRepResult = { accepted: false, isFinal: false, repNumber };
      if (state.phase !== 'capturing' || state.completedReps.length >= state.selectedReps ||
          state.completedReps.length >= MAX_CAPTURE_REPS || !Number.isFinite(now) || remainingMs(now) === 0 ||
          !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return rejected;
      const previous = state.boundaries[state.boundaries.length - 1];
      if (previous && start <= previous.end) return rejected;
      const boundary = { start, end };
      state.boundaries.push(boundary);
      state.completedReps.push(repNumber);
      state.currentRep = Math.min(state.completedReps.length + 1, state.selectedReps);
      const isFinal = state.completedReps.length === state.selectedReps;
      publish();
      return { accepted: true, isFinal, repNumber, boundary: { ...boundary } };
    },
    finish(id: number): boolean {
      if (id !== state.captureId || (state.phase !== 'countdown' && state.phase !== 'capturing')) return false;
      state.phase = 'complete';
      publish();
      return true;
    },
    remainingMs,
    shouldStop(now: number): boolean {
      return state.phase === 'capturing' &&
        (state.completedReps.length >= state.selectedReps || remainingMs(now) === 0);
    },
  };
}

export type CaptureSession = ReturnType<typeof createCaptureSession>;
