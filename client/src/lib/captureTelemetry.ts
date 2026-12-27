export const CAPTURE_TELEMETRY_WINDOW_MS = 2_000;
export const MAX_CAPTURE_TELEMETRY_SAMPLES = 512;

export interface CaptureTelemetrySnapshot {
  poseFps: number;
  renderFps: number;
  inferenceLatencyMs: number | null;
  meanInferenceLatencyMs: number | null;
  results: number;
}
interface ResultSample { at: number; valid: boolean; latency: number | null }

/** Pull-based telemetry: no timers and no React updates.
 * poseFps counts valid pose callbacks per second over the elapsed rolling window.
 * renderFps measures RAF callback cadence, NOT GPU draw throughput.
 * results and latency statistics cover callbacks retained in the same 2s window.
 * Use one monotonic millisecond clock for all methods (performance.now by default).
 */
export function createCaptureTelemetry(now: () => number = () => performance.now()) {
  let frames: number[] = [];
  let resultSamples: ResultSample[] = [];
  const initial = now();
  let startedAt = Number.isFinite(initial) ? initial : 0;
  let observedAt = startedAt;

  const acceptTime = (time: number): boolean => {
    if (!Number.isFinite(time) || time < observedAt) return false;
    observedAt = time;
    return true;
  };
  const prune = (time: number) => {
    const cutoff = time - CAPTURE_TELEMETRY_WINDOW_MS;
    frames = frames.filter(at => at > cutoff);
    resultSamples = resultSamples.filter(sample => sample.at > cutoff);
  };
  const finiteRate = (count: number, elapsed: number): number => {
    if (elapsed <= 0) return 0;
    const rate = count / elapsed * 1_000;
    return Number.isFinite(rate) ? rate : 0;
  };

  return {
    reset(): void {
      frames = [];
      resultSamples = [];
      const time = now();
      startedAt = Number.isFinite(time) ? time : observedAt;
      observedAt = startedAt;
    },
    recordFrame(time = now()): void {
      if (!acceptTime(time)) return;
      prune(time);
      frames.push(time);
      if (frames.length > MAX_CAPTURE_TELEMETRY_SAMPLES) frames.shift();
    },
    recordResult(latencyMs: number, valid: boolean, time = now()): void {
      if (!acceptTime(time)) return;
      prune(time);
      resultSamples.push({
        at: time, valid: valid === true,
        latency: Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : null,
      });
      if (resultSamples.length > MAX_CAPTURE_TELEMETRY_SAMPLES) resultSamples.shift();
    },
    snapshot(time = now()): CaptureTelemetrySnapshot {
      // An invalid/regressing read cannot poison the clock or resurrect expired samples.
      if (!acceptTime(time)) time = observedAt;
      prune(time);
      const elapsed = Math.min(CAPTURE_TELEMETRY_WINDOW_MS, Math.max(0, time - startedAt));
      const poseFps = finiteRate(resultSamples.filter(sample => sample.valid).length, elapsed);
      const renderFps = frames.length >= 2
        ? finiteRate(frames.length - 1, frames[frames.length - 1] - frames[0]) : 0;
      let latest: number | null = null;
      let mean: number | null = null;
      let count = 0;
      for (const sample of resultSamples) {
        if (sample.latency === null) continue;
        latest = sample.latency;
        count += 1;
        // Stable incremental mean avoids overflowing a sum of finite latencies.
        mean = mean === null ? sample.latency : mean + (sample.latency - mean) / count;
      }
      return {
        poseFps, renderFps, inferenceLatencyMs: latest,
        meanInferenceLatencyMs: mean, results: resultSamples.length,
      };
    },
  };
}

export type CaptureTelemetry = ReturnType<typeof createCaptureTelemetry>;
