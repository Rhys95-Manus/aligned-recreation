import { describe, expect, it } from 'vitest';
import { CAPTURE_TELEMETRY_WINDOW_MS, createCaptureTelemetry, MAX_CAPTURE_TELEMETRY_SAMPLES } from '../client/src/lib/captureTelemetry';

const fixture = () => {
  let clock = 0;
  const telemetry = createCaptureTelemetry(() => clock);
  return { telemetry, setClock: (value: number) => { clock = value; } };
};
const expectFinite = (snapshot: ReturnType<ReturnType<typeof createCaptureTelemetry>['snapshot']>) => {
  for (const value of Object.values(snapshot)) {
    expect(value === null || Number.isFinite(value)).toBe(true);
  }
};

describe('pull-based capture telemetry (F04)', () => {
  it('reports finite zero rates and null unknown latency without any results', () => {
    const { telemetry, setClock } = fixture();
    const empty = { poseFps: 0, renderFps: 0, inferenceLatencyMs: null, meanInferenceLatencyMs: null, results: 0 };
    expect(telemetry.snapshot()).toEqual(empty);
    setClock(2_000);
    expect(telemetry.snapshot()).toEqual(empty);
    telemetry.recordFrame();
    expect(telemetry.snapshot()).toEqual(empty);
  });

  it('measures valid pose callback rate separately from animation-frame cadence', () => {
    const { telemetry } = fixture();
    for (let time = 100; time <= 2_000; time += 100) {
      telemetry.recordFrame(time);
      telemetry.recordResult(12, time % 200 === 0, time);
    }
    expect(telemetry.snapshot(2_000)).toEqual({ poseFps: 5, renderFps: 10, inferenceLatencyMs: 12, meanInferenceLatencyMs: 12, results: 20 });
  });

  it('normalizes pose callbacks to elapsed time during the initial partial window', () => {
    const { telemetry } = fixture();
    telemetry.recordResult(8, true, 250);
    telemetry.recordResult(12, true, 500);
    expect(telemetry.snapshot(500)).toEqual({ poseFps: 4, renderFps: 0, inferenceLatencyMs: 12, meanInferenceLatencyMs: 10, results: 2 });
  });

  it('treats legitimate zero latency as known and excludes invalid latency from the mean', () => {
    const { telemetry } = fixture();
    telemetry.recordResult(0, true, 100);
    expect(telemetry.snapshot(100).inferenceLatencyMs).toBe(0);
    telemetry.recordResult(20, false, 200);
    telemetry.recordResult(NaN, true, 300);
    telemetry.recordResult(-1, false, 400);
    telemetry.recordResult(Infinity, true, 500);
    telemetry.recordResult(0, true, 600);
    const snapshot = telemetry.snapshot(1_000);
    expect(snapshot).toMatchObject({ poseFps: 4, renderFps: 0, inferenceLatencyMs: 0, results: 6 });
    expect(snapshot.meanInferenceLatencyMs).toBeCloseTo(20 / 3);
  });

  it('reports null latency when all callbacks have unknown/invalid measurements', () => {
    const { telemetry } = fixture();
    telemetry.recordResult(NaN, true, 100);
    telemetry.recordResult(-1, true, 200);
    telemetry.recordResult(Infinity, true, 300);
    expect(telemetry.snapshot(1_000)).toEqual({ poseFps: 3, renderFps: 0, inferenceLatencyMs: null, meanInferenceLatencyMs: null, results: 3 });
  });

  it('expires samples at the exact rolling-window boundary without timers', () => {
    const { telemetry } = fixture();
    telemetry.recordFrame(100); telemetry.recordResult(10, true, 100);
    telemetry.recordFrame(200); telemetry.recordResult(20, true, 200);
    expect(telemetry.snapshot(2_099).results).toBe(2);
    expect(telemetry.snapshot(2_100)).toMatchObject({ results: 1, poseFps: 0.5, renderFps: 0, inferenceLatencyMs: 20, meanInferenceLatencyMs: 20 });
    expect(telemetry.snapshot(2_200)).toEqual({ poseFps: 0, renderFps: 0, inferenceLatencyMs: null, meanInferenceLatencyMs: null, results: 0 });
    expect(CAPTURE_TELEMETRY_WINDOW_MS).toBe(2_000);
  });

  it('bounds retained samples even for extremely dense callbacks and duplicate frame timestamps', () => {
    const { telemetry } = fixture();
    for (let i = 0; i < MAX_CAPTURE_TELEMETRY_SAMPLES * 10; i += 1) {
      telemetry.recordFrame(1_000);
      telemetry.recordResult(i, true, 1_000);
    }
    const snapshot = telemetry.snapshot(1_000);
    expect(snapshot.results).toBe(MAX_CAPTURE_TELEMETRY_SAMPLES);
    expect(snapshot.poseFps).toBe(MAX_CAPTURE_TELEMETRY_SAMPLES);
    expect(snapshot.renderFps).toBe(0);
    expect(snapshot.inferenceLatencyMs).toBe(MAX_CAPTURE_TELEMETRY_SAMPLES * 10 - 1);
    expectFinite(snapshot);
    expect(telemetry.snapshot(3_000).results).toBe(0);
  });

  it('keeps every numeric value finite with invalid times and very large finite latency', () => {
    const { telemetry } = fixture();
    telemetry.recordFrame(NaN);
    telemetry.recordFrame(Infinity);
    telemetry.recordResult(1, true, NaN);
    expect(telemetry.snapshot(NaN).results).toBe(0);
    telemetry.recordFrame(10);
    telemetry.recordFrame(20);
    telemetry.recordResult(Number.MAX_VALUE, true, 20);
    telemetry.recordResult(Number.MAX_VALUE, true, 30);
    telemetry.recordResult(0, true, 40);
    telemetry.recordResult(1, true, 10); // Out-of-order callback cannot regress the clock.
    expect(telemetry.snapshot(Infinity).results).toBe(3);
    expectFinite(telemetry.snapshot(Infinity));
    expectFinite(telemetry.snapshot(-Infinity));
    expectFinite(telemetry.snapshot(Number.MAX_VALUE));
  });

  it('does not resurrect samples on regressing reads', () => {
    const { telemetry } = fixture();
    telemetry.recordFrame(100); telemetry.recordResult(1, true, 100);
    expect(telemetry.snapshot(3_000).results).toBe(0);
    expect(telemetry.snapshot(100).results).toBe(0);
    telemetry.recordResult(1, true, 100);
    expect(telemetry.snapshot(3_000).results).toBe(0);
  });

  it('reset clears rates, results and latency and begins a new measurement epoch', () => {
    const { telemetry, setClock } = fixture();
    setClock(100); telemetry.recordFrame(); telemetry.recordResult(10, true);
    setClock(200); telemetry.recordFrame(); telemetry.recordResult(20, true);
    expect(telemetry.snapshot().results).toBe(2);
    setClock(1_000); telemetry.reset();
    expect(telemetry.snapshot()).toEqual({ poseFps: 0, renderFps: 0, inferenceLatencyMs: null, meanInferenceLatencyMs: null, results: 0 });
    setClock(1_250); telemetry.recordResult(0, true);
    expect(telemetry.snapshot().poseFps).toBe(4);
    expect(telemetry.snapshot().inferenceLatencyMs).toBe(0);
    setClock(1_500); telemetry.reset(); telemetry.reset();
    expect(telemetry.snapshot().results).toBe(0);
  });
});
