export const TRACKING_FAILED_MESSAGE =
  'Tracking failed. We could not detect your movement, so this session was not scored or saved. Keep your full body in view and try again.';

/** Minimum data gate only; this is not a motion-accuracy or scoring evaluator. */
export function hasValidPoseFrames(frames: unknown): boolean {
  if (!Array.isArray(frames)) return false;
  return frames.some(frame => {
    const landmarks = frame?.landmarks;
    return Array.isArray(landmarks) && landmarks.length === 33 &&
      landmarks.every(point => point && Number.isFinite(point.x) && Number.isFinite(point.y)) &&
      landmarks.slice(11).some(point => Number.isFinite(point.visibility) && point.visibility >= 0.5);
  });
}

/** One synchronous claim per capture; stale completion callbacks cannot claim a newer capture. */
export function createCaptureFinalizer() {
  let generation = 0;
  let finalized = true;
  return {
    begin() { generation += 1; finalized = false; return generation; },
    currentId() { return generation; },
    claim(id: number) {
      if (id !== generation || finalized) return false;
      finalized = true;
      return true;
    },
  };
}

/** Own recorder URLs independently of stream effects and late recorder callbacks. */
export function createRecorderUrlOwner(urlApi: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'> = URL) {
  let current: string | null = null;
  let disposed = false;
  return {
    replace(blob: Blob): string | null {
      if (disposed) return null;
      const next = urlApi.createObjectURL(blob);
      if (current) urlApi.revokeObjectURL(current);
      current = next;
      return current;
    },
    clear() {
      if (current) urlApi.revokeObjectURL(current);
      current = null;
    },
    activate() { disposed = false; },
    dispose() { this.clear(); disposed = true; },
  };
}
