import { describe, expect, it, vi } from 'vitest';
import {
  CAMERA_ACQUISITION_ERRORS,
  CAMERA_ACQUISITION_LIMITS,
  createCameraAcquisition,
  type CameraAcquisition,
  type CameraAcquisitionDependencies,
  type CameraPose,
  type CameraRecorder,
  type CameraTimerHandle,
} from '../client/src/lib/cameraAcquisition';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
const validResult = () => ({ poseLandmarks: Array.from({ length: 33 }, () => ({ x: 0, y: 0.5, z: 0, visibility: 0.9 })) });

class FakePlatform {
  time = 0;
  nextHandle = 1;
  timers = new Map<number, { callback: () => void; due: number }>();
  frames = new Map<number, FrameRequestCallback>();
  setTimeout = (callback: () => void, ms: number) => {
    const handle = this.nextHandle++;
    this.timers.set(handle, { callback, due: this.time + ms });
    return handle;
  };
  clearTimeout = (handle: CameraTimerHandle) => { this.timers.delete(handle as number); };
  requestAnimationFrame = (callback: FrameRequestCallback) => {
    const handle = this.nextHandle++;
    this.frames.set(handle, callback);
    return handle;
  };
  cancelAnimationFrame = (handle: number) => { this.frames.delete(handle); };
  tick(ms = 16) {
    this.time += ms;
    const callbacks = Array.from(this.frames.values());
    this.frames.clear();
    callbacks.forEach(callback => callback(this.time));
  }
  async advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      const next = Array.from(this.timers.entries()).filter(([, value]) => value.due <= end)
        .sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      this.time = next[1].due;
      this.timers.delete(next[0]);
      next[1].callback();
      await flush();
    }
    this.time = end;
    await flush();
  }
}
class FakeTrack {
  readyState: MediaStreamTrackState = 'live';
  listeners = new Set<() => void>();
  addEventListener = vi.fn((_event: string, listener: () => void) => { this.listeners.add(listener); });
  removeEventListener = vi.fn((_event: string, listener: () => void) => { this.listeners.delete(listener); });
  stop = vi.fn(() => {
    this.readyState = 'ended';
    Array.from(this.listeners).forEach(listener => listener());
  });
  end() { this.readyState = 'ended'; Array.from(this.listeners).forEach(listener => listener()); }
}
function fakeStream(trackCount = 2) {
  const tracks = Array.from({ length: trackCount }, () => new FakeTrack());
  const stream = { getTracks: () => tracks } as unknown as MediaStream;
  return { stream, tracks };
}
function fakeVideo() {
  return {
    srcObject: null,
    muted: false,
    playsInline: false,
    readyState: 4,
    play: vi.fn(() => Promise.resolve()),
    pause: vi.fn(),
  } as unknown as HTMLVideoElement;
}
class FakePose implements CameraPose {
  resultCallback: ((results: any) => void) | null = null;
  initialize = vi.fn(() => Promise.resolve());
  send = vi.fn((_input: { image: HTMLVideoElement }): Promise<void> => Promise.resolve());
  close = vi.fn(() => Promise.resolve());
  onResults = vi.fn((callback: (results: any) => void) => { this.resultCallback = callback; });
  emit(results: any = validResult()) { this.resultCallback?.(results); }
}
class FakeRecorder implements CameraRecorder {
  state: RecordingState = 'inactive';
  mimeType = 'video/webm';
  ondataavailable: MediaRecorder['ondataavailable'] = null;
  onstop: MediaRecorder['onstop'] = null;
  onerror: MediaRecorder['onerror'] = null;
  start = vi.fn(() => { this.state = 'recording'; });
  stop = vi.fn(() => { this.state = 'inactive'; });
  data(text: string) {
    this.ondataavailable?.call(this as unknown as MediaRecorder, { data: new Blob([text], { type: this.mimeType }) } as BlobEvent);
  }
  finish() {
    this.state = 'inactive';
    this.onstop?.call(this as unknown as MediaRecorder, {} as Event);
  }
  error(error: unknown = new Error('recorder failed')) {
    this.onerror?.call(this as unknown as MediaRecorder, error as ErrorEvent);
  }
}
function harness(overrides: Partial<CameraAcquisitionDependencies> = {}) {
  const platform = new FakePlatform();
  const streams: ReturnType<typeof fakeStream>[] = [];
  const poses: FakePose[] = [];
  const recorders: FakeRecorder[] = [];
  let video: HTMLVideoElement | null = fakeVideo();
  const onState = vi.fn();
  const onResult = vi.fn();
  const onFrame = vi.fn();
  const getUserMedia = vi.fn(async () => {
    const capture = fakeStream(); streams.push(capture); return capture.stream;
  });
  const createPose = vi.fn(() => { const pose = new FakePose(); poses.push(pose); return pose; });
  const createRecorder = vi.fn(() => { const recorder = new FakeRecorder(); recorders.push(recorder); return recorder; });
  const deps: CameraAcquisitionDependencies = {
    getUserMedia, createPose, getVideo: () => video, onState, onResult, onFrame,
    now: () => platform.time,
    setTimeout: platform.setTimeout, clearTimeout: platform.clearTimeout,
    requestAnimationFrame: platform.requestAnimationFrame,
    cancelAnimationFrame: platform.cancelAnimationFrame,
    createRecorder, isRecorderTypeSupported: () => true,
    ...overrides,
  };
  const controller = createCameraAcquisition(deps);
  return { controller, platform, streams, poses, recorders, onState, onResult, onFrame,
    getUserMedia, createPose, createRecorder, deps,
    get video() { return video; }, set video(value: HTMLVideoElement | null) { video = value; } };
}
async function ready(h: ReturnType<typeof harness>) {
  const promise = h.controller.start();
  await flush();
  h.poses.at(-1)!.emit();
  expect(await promise).toBe(true);
}
function expectEmpty(controller: CameraAcquisition, platform: FakePlatform) {
  expect(controller.getSnapshot()).toMatchObject({ active: false, ready: false, pendingStart: false,
    streams: 0, tracks: 0, poses: 0, raf: 0, timers: 0, recorders: 0, recordingChunks: 0,
    inFlight: 0, videoAttached: false });
  expect(platform.frames.size).toBe(0);
  expect(platform.timers.size).toBe(0);
}

describe('camera acquisition F02/F03', () => {
  it('exports the bounded production defaults', () => {
    expect(CAMERA_ACQUISITION_LIMITS).toEqual({ startupTimeoutMs: 45_000, firstValidTimeoutMs: 30_000,
      sendTimeoutMs: 8_000, consecutiveSendFailures: 3 });
  });
  it('starts only after initialization AND the existing valid-pose predicate', async () => {
    const h = harness();
    expect(h.controller.getSnapshot().phase).toBe('idle');
    expect(h.controller.schedule(vi.fn(), 1)).toBeNull();
    const start = h.controller.start(); await flush();
    expect(h.poses[0].initialize).toHaveBeenCalledTimes(1);
    expect(h.controller.isActive()).toBe(true);
    expect(h.controller.isReady()).toBe(false);
    expect(h.controller.getSnapshot()).toMatchObject({ phase: 'tracking', initialized: true, timers: 2 });
    h.poses[0].emit({});
    h.poses[0].emit({ poseLandmarks: [] });
    const bad = validResult(); bad.poseLandmarks[0].x = NaN; h.poses[0].emit(bad);
    const invisible = validResult(); invisible.poseLandmarks.forEach(point => { point.visibility = 0; }); h.poses[0].emit(invisible);
    expect(h.controller.isReady()).toBe(false);
    h.poses[0].emit();
    expect(await start).toBe(true);
    expect(h.controller.isReady()).toBe(true);
    expect(h.controller.getSnapshot()).toMatchObject({ phase: 'ready', timers: 0, streams: 1, poses: 1, raf: 1 });
    expect(h.onState.mock.calls.map(([state]) => state.phase)).toEqual(['starting', 'tracking', 'ready']);
    expect(h.onResult).toHaveBeenCalledTimes(5);
    h.controller.stop(); expectEmpty(h.controller, h.platform);
  });
  it('coalesces concurrent starts by exact promise identity and reuses an attached ready camera', async () => {
    const h = harness();
    const one = h.controller.start(), two = h.controller.start();
    expect(two).toBe(one); await flush();
    expect(h.controller.start()).toBe(one);
    h.poses[0].emit(); expect(await one).toBe(true);
    expect(await h.controller.start()).toBe(true);
    expect(h.getUserMedia).toHaveBeenCalledTimes(1); expect(h.createPose).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });
  it.each([
    ['NotAllowedError', CAMERA_ACQUISITION_ERRORS.permission],
    ['PermissionDeniedError', CAMERA_ACQUISITION_ERRORS.permission],
    ['NotFoundError', CAMERA_ACQUISITION_ERRORS.noCamera],
    ['NotReadableError', CAMERA_ACQUISITION_ERRORS.unavailable],
  ])('rolls back %s to a friendly error and resolves false', async (name, error) => {
    const h = harness({ getUserMedia: () => Promise.reject(Object.assign(new Error('raw detail'), { name })) });
    expect(await h.controller.start()).toBe(false);
    expect(h.controller.getSnapshot()).toMatchObject({ phase: 'failed', error });
    expect(h.createPose).not.toHaveBeenCalled(); expectEmpty(h.controller, h.platform);
  });
  it('handles a throwing getUserMedia dependency without a rejected start', async () => {
    const h = harness({ getUserMedia: () => { throw new Error('no API'); } });
    expect(await h.controller.start()).toBe(false); expectEmpty(h.controller, h.platform);
  });
  it('stops an empty or already-ended camera safely', async () => {
    const empty = harness({ getUserMedia: async () => fakeStream(0).stream });
    expect(await empty.controller.start()).toBe(false);
    expect(empty.controller.getSnapshot().error).toBe(CAMERA_ACQUISITION_ERRORS.noCamera);
    expectEmpty(empty.controller, empty.platform);
    const capture = fakeStream(); capture.tracks[0].readyState = 'ended';
    const ended = harness({ getUserMedia: async () => capture.stream });
    expect(await ended.controller.start()).toBe(false);
    capture.tracks.forEach(track => expect(track.stop).toHaveBeenCalledTimes(1));
    expectEmpty(ended.controller, ended.platform);
  });
  it('bounds pending getUserMedia and stops its late stream exactly once', async () => {
    const pending = deferred<MediaStream>(); const capture = fakeStream();
    const h = harness({ getUserMedia: () => pending.promise });
    const start = h.controller.start(); await h.platform.advance(CAMERA_ACQUISITION_LIMITS.startupTimeoutMs);
    expect(await start).toBe(false); expectEmpty(h.controller, h.platform);
    pending.resolve(capture.stream); await flush();
    capture.tracks.forEach(track => expect(track.stop).toHaveBeenCalledTimes(1));
    expect(h.createPose).not.toHaveBeenCalled(); expectEmpty(h.controller, h.platform);
  });
  it('ignores a late getUserMedia rejection after leaving', async () => {
    const pending = deferred<MediaStream>();
    const h = harness({ getUserMedia: () => pending.promise });
    const start = h.controller.start(); h.controller.stop();
    expect(await start).toBe(false);
    pending.reject(Object.assign(new Error('late'), { name: 'NotAllowedError' })); await flush();
    expect(h.controller.getSnapshot().phase).toBe('stopped');
    expect(h.onState.mock.calls.map(([state]) => state.phase)).toEqual(['starting', 'stopped']);
    expectEmpty(h.controller, h.platform);
  });
  it('does not let a cancelled late stream steal a newer attempt', async () => {
    const old = deferred<MediaStream>(); const oldCapture = fakeStream();
    const newer = fakeStream(); const pose = new FakePose();
    const getUserMedia = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(newer.stream);
    const h = harness({ getUserMedia, createPose: () => pose });
    const first = h.controller.start(); h.controller.stop(); expect(await first).toBe(false);
    const second = h.controller.start(); await flush(); pose.emit(); expect(await second).toBe(true);
    old.resolve(oldCapture.stream); await flush();
    oldCapture.tracks.forEach(track => expect(track.stop).toHaveBeenCalledTimes(1));
    newer.tracks.forEach(track => expect(track.stop).not.toHaveBeenCalled());
    expect(h.controller.isReady()).toBe(true); h.controller.stop();
  });
  it.each(['resolve', 'reject'] as const)('leaving during initialize ignores its late %s and closes the captured pose once', async completion => {
    const init = deferred<void>(); const pose = new FakePose(); pose.initialize.mockImplementation(() => init.promise);
    const h = harness({ createPose: () => pose });
    const start = h.controller.start(); await flush(); pose.emit();
    expect(h.controller.isReady()).toBe(false); expect(h.onResult).not.toHaveBeenCalled();
    h.controller.stop(); expect(await start).toBe(false); h.controller.stop();
    if (completion === 'resolve') init.resolve(); else init.reject(new Error('late init'));
    await flush(); pose.emit();
    expect(pose.close).toHaveBeenCalledTimes(1); expect(h.onResult).not.toHaveBeenCalled();
    h.streams[0].tracks.forEach(track => expect(track.stop).toHaveBeenCalledTimes(1));
    expectEmpty(h.controller, h.platform);
  });
  it('waits for slow initialization and refuses a pre-initialize result as readiness', async () => {
    const init = deferred<void>(); const pose = new FakePose(); pose.initialize.mockImplementation(() => init.promise);
    const h = harness({ createPose: () => pose });
    const start = h.controller.start(); await flush(); pose.emit();
    await h.platform.advance(10_000); expect(h.controller.isReady()).toBe(false);
    init.resolve(); await flush(); expect(h.controller.getSnapshot().phase).toBe('tracking');
    expect(h.controller.isReady()).toBe(false); pose.emit(); expect(await start).toBe(true);
    h.controller.stop(); expect(pose.close).toHaveBeenCalledTimes(1);
  });
  it('bounds slow initialization with the overall startup deadline', async () => {
    const init = deferred<void>(); const pose = new FakePose(); pose.initialize.mockImplementation(() => init.promise);
    const h = harness({ createPose: () => pose });
    const start = h.controller.start(); await flush(); await h.platform.advance(CAMERA_ACQUISITION_LIMITS.startupTimeoutMs);
    expect(await start).toBe(false); expect(h.controller.getSnapshot().error).toBe(CAMERA_ACQUISITION_ERRORS.model);
    init.resolve(); await flush(); pose.emit(); expect(pose.close).toHaveBeenCalledTimes(1);
    expect(h.onResult).not.toHaveBeenCalled(); expectEmpty(h.controller, h.platform);
  });
  it('rolls back a failed model initialize and a throwing model factory', async () => {
    const pose = new FakePose(); pose.initialize.mockRejectedValue(new Error('model failed'));
    const h = harness({ createPose: () => pose });
    expect(await h.controller.start()).toBe(false); expect(pose.close).toHaveBeenCalledTimes(1);
    expect(h.controller.getSnapshot().error).toBe(CAMERA_ACQUISITION_ERRORS.model);
    expectEmpty(h.controller, h.platform);
    const throwing = harness({ createPose: () => { throw new Error('factory failed'); } });
    expect(await throwing.controller.start()).toBe(false); expectEmpty(throwing.controller, throwing.platform);
  });
  it('expires missing valid tracking after 30 seconds even when sends succeed', async () => {
    const h = harness(); const start = h.controller.start(); await flush();
    h.platform.tick(); await flush(); h.poses[0].emit({ poseLandmarks: [] });
    await h.platform.advance(CAMERA_ACQUISITION_LIMITS.firstValidTimeoutMs);
    expect(await start).toBe(false); expect(h.controller.getSnapshot().error).toBe(CAMERA_ACQUISITION_ERRORS.tracking);
    h.poses[0].emit(); expect(h.onResult).toHaveBeenCalledTimes(1);
    expectEmpty(h.controller, h.platform);
  });
  it('uses the earlier overall deadline when initialization nearly exhausts startup', async () => {
    const init = deferred<void>(); const pose = new FakePose(); pose.initialize.mockImplementation(() => init.promise);
    const h = harness({ createPose: () => pose }); const start = h.controller.start(); await flush();
    await h.platform.advance(44_000); init.resolve(); await flush(); await h.platform.advance(1_000);
    expect(await start).toBe(false); expect(h.controller.getSnapshot().error).toBe(CAMERA_ACQUISITION_ERRORS.tracking);
    expectEmpty(h.controller, h.platform);
  });
  it('rolls back missing video and a failed or hanging play()', async () => {
    const missing = harness({ getVideo: () => null });
    expect(await missing.controller.start()).toBe(false); expectEmpty(missing.controller, missing.platform);
    for (const hanging of [false, true]) {
      const h = harness(); const play = deferred<void>();
      vi.mocked(h.video!.play).mockImplementation(() => play.promise);
      const start = h.controller.start(); await flush();
      if (hanging) await h.platform.advance(CAMERA_ACQUISITION_LIMITS.startupTimeoutMs); else play.reject(new Error('play failed'));
      expect(await start).toBe(false); expect(h.video!.srcObject).toBeNull();
      play.resolve(); await flush(); expect(h.createPose).not.toHaveBeenCalled(); expectEmpty(h.controller, h.platform);
    }
  });
  it('runs onFrame on every tick, schedules first, uses the captured video and has only one send in flight', async () => {
    const h = harness(); await ready(h); const captureVideo = h.video!;
    const flight = deferred<void>(); h.poses[0].send.mockImplementation(() => flight.promise);
    h.deps.onFrame = vi.fn(() => { expect(h.platform.frames.size).toBe(1); });
    h.platform.tick(); h.video = fakeVideo(); h.platform.tick(); h.platform.tick();
    expect(h.deps.onFrame).toHaveBeenCalledTimes(3); expect(h.poses[0].send).toHaveBeenCalledTimes(1);
    expect(h.poses[0].send).toHaveBeenCalledWith({ image: captureVideo });
    h.poses[0].emit(); expect(h.onResult.mock.calls.at(-1)![1]).toBe(32);
    expect(h.controller.getSnapshot().inFlight).toBe(1);
    flight.resolve(); await flush(); h.platform.tick(); expect(h.poses[0].send).toHaveBeenCalledTimes(2);
    h.controller.stop(); expectEmpty(h.controller, h.platform);
  });
  it('keeps the RAF alive while video data is not yet available', async () => {
    const h = harness(); const start = h.controller.start(); await flush();
    Object.defineProperty(h.video, 'readyState', { value: 1, writable: true });
    h.platform.tick(); h.platform.tick(); expect(h.onFrame).toHaveBeenCalledTimes(2);
    expect(h.poses[0].send).not.toHaveBeenCalled();
    Object.defineProperty(h.video, 'readyState', { value: 4 }); h.platform.tick(); await flush();
    expect(h.poses[0].send).toHaveBeenCalledTimes(1); h.poses[0].emit(); expect(await start).toBe(true);
    h.controller.stop();
  });
  it.each(['resolve', 'reject'] as const)('leaving during send ignores late results and late %s', async completion => {
    const h = harness(); await ready(h); const flight = deferred<void>();
    h.poses[0].send.mockImplementation(() => flight.promise); h.platform.tick();
    const onResultCalls = h.onResult.mock.calls.length; const lateRAF = Array.from(h.platform.frames.values())[0];
    const lateTimer = Array.from(h.platform.timers.values())[0].callback;
    h.controller.stop();
    if (completion === 'resolve') flight.resolve(); else flight.reject(new Error('late send'));
    await flush(); h.poses[0].emit(); lateRAF(100); lateTimer();
    expect(h.onResult).toHaveBeenCalledTimes(onResultCalls); expect(h.onFrame).toHaveBeenCalledTimes(1);
    expect(h.poses[0].close).toHaveBeenCalledTimes(1); expectEmpty(h.controller, h.platform);
  });
  it.each(['promise rejection', 'synchronous throw'])('stops the circuit after three consecutive send failures (%s), without log storms', async kind => {
    const h = harness(); await ready(h);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      h.poses[0].send.mockImplementation(() => {
        if (kind === 'synchronous throw') throw new Error('send failed');
        return Promise.reject(new Error('send failed'));
      });
      for (let i = 0; i < 10; i++) { h.platform.tick(); await flush(); }
      expect(h.poses[0].send).toHaveBeenCalledTimes(3);
      expect(h.onState.mock.calls.filter(([state]) => state.phase === 'failed')).toHaveLength(1);
      expect(log).not.toHaveBeenCalled(); expect(h.poses[0].close).toHaveBeenCalledTimes(1);
      expectEmpty(h.controller, h.platform);
    } finally { log.mockRestore(); }
  });
  it('resets consecutive failure count after a successful send', async () => {
    const h = harness(); await ready(h);
    h.poses[0].send.mockRejectedValueOnce(new Error('one')).mockRejectedValueOnce(new Error('two'))
      .mockResolvedValueOnce().mockRejectedValueOnce(new Error('one again'));
    for (let i = 0; i < 4; i++) { h.platform.tick(); await flush(); }
    expect(h.controller.isReady()).toBe(true); expect(h.controller.getSnapshot().consecutiveSendFailures).toBe(1);
    h.controller.stop();
  });
  it('bounds a hung send at 8 seconds, failing closed without a concurrent retry', async () => {
    const h = harness(); await ready(h); const flight = deferred<void>();
    h.poses[0].send.mockImplementation(() => flight.promise); h.platform.tick();
    for (let i = 0; i < 10; i++) h.platform.tick();
    expect(h.poses[0].send).toHaveBeenCalledTimes(1); await h.platform.advance(8_000);
    expect(h.controller.getSnapshot().error).toBe(CAMERA_ACQUISITION_ERRORS.tracking);
    expectEmpty(h.controller, h.platform); flight.reject(new Error('late')); await flush();
    expect(h.poses[0].close).toHaveBeenCalledTimes(1);
  });
  it('accepts shorter injectable deadlines', async () => {
    const never = deferred<MediaStream>();
    const startup = harness({ getUserMedia: () => never.promise, startupTimeoutMs: 10 });
    const pending = startup.controller.start(); await startup.platform.advance(10); expect(await pending).toBe(false);
    const tracking = harness({ firstValidTimeoutMs: 20 });
    const start = tracking.controller.start(); await flush(); await tracking.platform.advance(20); expect(await start).toBe(false);
    const send = harness({ sendTimeoutMs: 30 }); await ready(send);
    send.poses[0].send.mockImplementation(() => deferred<void>().promise); send.platform.tick();
    await send.platform.advance(30); expectEmpty(send.controller, send.platform);
  });
  it('owns application timers and invalidates even manually delivered stale callbacks', async () => {
    const h = harness(); await ready(h); const callback = vi.fn();
    const cleared = h.controller.schedule(callback, 5)!; h.controller.clearTimer(cleared); h.controller.clearTimer(cleared);
    const handle = h.controller.schedule(callback, 10)!; const stale = h.platform.timers.get(handle as number)!.callback;
    await h.platform.advance(10); expect(callback).toHaveBeenCalledTimes(1);
    h.controller.clearTimer(handle); h.controller.schedule(callback, 50);
    h.controller.stop(); stale(); await h.platform.advance(100); expect(callback).toHaveBeenCalledTimes(1);
    expectEmpty(h.controller, h.platform);
  });
  it('does not detach a video source that another owner has replaced', async () => {
    const h = harness(); await ready(h); const other = fakeStream().stream; h.video!.srcObject = other;
    h.controller.stop(); expect(h.video!.srcObject).toBe(other); expect(h.video!.pause).not.toHaveBeenCalled();
    h.streams[0].tracks.forEach(track => expect(track.stop).toHaveBeenCalledTimes(1));
    expectEmpty(h.controller, h.platform);
  });
  it('safely reacquires on a changed ready video while the previous send is in flight', async () => {
    const h = harness(); await ready(h); const oldVideo = h.video!; const oldPose = h.poses[0];
    const flight = deferred<void>(); oldPose.send.mockImplementation(() => flight.promise); h.platform.tick();
    h.video = fakeVideo(); const next = h.controller.start(); await flush();
    expect(oldVideo.srcObject).toBeNull(); expect(oldPose.close).toHaveBeenCalledTimes(1);
    expect(h.getUserMedia).toHaveBeenCalledTimes(2); expect(h.video.srcObject).toBe(h.streams[1].stream);
    oldPose.emit(); expect(h.controller.isReady()).toBe(false);
    h.poses[1].emit(); expect(await next).toBe(true); flight.resolve(); await flush();
    expect(h.controller.isReady()).toBe(true); h.controller.stop(); expectEmpty(h.controller, h.platform);
  });
  it('handles track-ended failure once and stops every captured track once', async () => {
    const h = harness(); await ready(h); h.streams[0].tracks[0].end();
    h.streams[0].tracks[1].end(); h.controller.stop();
    h.streams[0].tracks.forEach(track => { expect(track.stop).toHaveBeenCalledTimes(1); expect(track.listeners.size).toBe(0); });
    expect(h.onState.mock.calls.filter(([state]) => state.phase === 'failed')).toHaveLength(1);
    expect(h.poses[0].close).toHaveBeenCalledTimes(1); expectEmpty(h.controller, h.platform);
  });
  it('survives ten full retries without retaining any old resource or delivering old results', async () => {
    const h = harness();
    for (let i = 0; i < 10; i++) {
      await ready(h); const pose = h.poses[i]; const calls = h.onResult.mock.calls.length;
      h.platform.tick(); await flush(); h.controller.schedule(vi.fn(), 10_000); h.controller.stop();
      pose.emit(); expect(h.onResult).toHaveBeenCalledTimes(calls);
      expect(pose.close).toHaveBeenCalledTimes(1);
      h.streams[i].tracks.forEach(track => expect(track.stop).toHaveBeenCalledTimes(1));
      expectEmpty(h.controller, h.platform);
    }
    expect(h.getUserMedia).toHaveBeenCalledTimes(10); expect(h.createPose).toHaveBeenCalledTimes(10);
  });
  it('absorbs throwing and rejecting consumer callbacks and a rejected close()', async () => {
    const h = harness({ onState: () => { throw new Error('state'); },
      onFrame: () => Promise.reject(new Error('frame')),
      onResult: () => Promise.reject(new Error('result')) });
    const start = h.controller.start(); await flush(); h.poses[0].close.mockRejectedValue(new Error('close'));
    h.poses[0].emit(); expect(await start).toBe(true); h.platform.tick(); await flush();
    h.controller.schedule(() => { throw new Error('scheduled'); }, 1); await h.platform.advance(1);
    h.controller.stop(); await flush(); expectEmpty(h.controller, h.platform);
  });
  it('honors synchronous stop from onState/onFrame/onResult callbacks', async () => {
    const h = harness(); h.deps.onState = state => { if (state.phase === 'starting') h.controller.stop(); };
    expect(await h.controller.start()).toBe(false); expect(h.getUserMedia).not.toHaveBeenCalled(); expectEmpty(h.controller, h.platform);
    h.deps.onState = h.onState; await ready(h);
    h.deps.onFrame = () => h.controller.stop(); h.platform.tick(); expect(h.poses[0].send).not.toHaveBeenCalled();
    expectEmpty(h.controller, h.platform);
    await ready(h); h.deps.onResult = () => h.controller.stop(); h.poses[1].emit(); expectEmpty(h.controller, h.platform);
  });
  it.each(['onState', 'onResult'] as const)('resolves false when %s leaves synchronously on the first valid result', async callback => {
    const h = harness();
    if (callback === 'onState') h.deps.onState = state => { if (state.phase === 'ready') h.controller.stop(); };
    else h.deps.onResult = () => h.controller.stop();
    const start = h.controller.start(); await flush(); h.poses[0].emit();
    expect(await start).toBe(false); expectEmpty(h.controller, h.platform);
  });
  it('closes a pose created by a factory that synchronously cancels its attempt', async () => {
    const h = harness(); const pose = new FakePose();
    h.deps.createPose = () => { h.controller.stop(); return pose; };
    expect(await h.controller.start()).toBe(false);
    expect(pose.close).toHaveBeenCalledTimes(1); expect(pose.initialize).not.toHaveBeenCalled();
    expectEmpty(h.controller, h.platform);
  });
  it('configures only a captured pose before registering results and initializing', async () => {
    const configurePose = vi.fn((pose: CameraPose) => {
      expect(pose.onResults).not.toHaveBeenCalled(); expect(pose.initialize).not.toHaveBeenCalled();
    });
    const h = harness({ configurePose }); await ready(h);
    expect(configurePose).toHaveBeenCalledTimes(1); expect(configurePose).toHaveBeenCalledWith(h.poses[0]);
    h.controller.stop(); expectEmpty(h.controller, h.platform);
  });
  it('closes the captured pose exactly once and rolls back if configurePose throws', async () => {
    const h = harness({ configurePose: () => { throw new Error('setOptions failed'); } });
    expect(await h.controller.start()).toBe(false);
    expect(h.controller.getSnapshot().error).toBe(CAMERA_ACQUISITION_ERRORS.model);
    expect(h.poses[0].close).toHaveBeenCalledTimes(1);
    expect(h.poses[0].onResults).not.toHaveBeenCalled(); expect(h.poses[0].initialize).not.toHaveBeenCalled();
    h.streams[0].tracks.forEach(track => expect(track.stop).toHaveBeenCalledTimes(1));
    h.controller.stop(); expect(h.poses[0].close).toHaveBeenCalledTimes(1); expectEmpty(h.controller, h.platform);
  });
  it('rolls back when browser RAF scheduling is unavailable', async () => {
    const h = harness({ requestAnimationFrame: () => { throw new Error('unavailable'); } });
    expect(await h.controller.start()).toBe(false);
    expect(h.controller.getSnapshot().error).toBe(CAMERA_ACQUISITION_ERRORS.unavailable);
    expect(h.poses[0].close).toHaveBeenCalledTimes(1); expectEmpty(h.controller, h.platform);
  });
});

describe('camera-owned recording', () => {
  it('requires readiness, owns one recorder, and chooses supported WebM with fallback to browser default', async () => {
    const h = harness(); const blob = vi.fn(); expect(h.controller.startRecording(blob)).toBe(false);
    await ready(h); expect(h.controller.startRecording(blob)).toBe(true); expect(h.controller.startRecording(blob)).toBe(false);
    expect(h.createRecorder).toHaveBeenCalledWith(h.streams[0].stream, { mimeType: 'video/webm' });
    h.controller.stop(); expectEmpty(h.controller, h.platform);
    const fallback = harness({ isRecorderTypeSupported: () => false }); await ready(fallback);
    expect(fallback.controller.startRecording(blob)).toBe(true);
    expect(fallback.createRecorder).toHaveBeenCalledWith(fallback.streams[0].stream, undefined); fallback.controller.stop();
    const codec = harness({ isRecorderTypeSupported: type => type === 'video/webm;codecs=vp8' }); await ready(codec);
    expect(codec.controller.startRecording(blob)).toBe(true);
    expect(codec.createRecorder).toHaveBeenCalledWith(codec.streams[0].stream, { mimeType: 'video/webm;codecs=vp8' }); codec.controller.stop();
  });
  it('finishes final data after stream stop and publishes one blob, then clears every handler', async () => {
    const h = harness(); await ready(h); const onBlob = vi.fn();
    expect(h.controller.startRecording(onBlob)).toBe(true); const recorder = h.recorders[0]; recorder.data('first');
    const oldOnStop = recorder.onstop!; h.controller.stop({ finishRecording: true });
    h.streams[0].tracks.forEach(track => expect(track.stop).toHaveBeenCalledTimes(1));
    expect(recorder.stop).toHaveBeenCalledTimes(1); expect(onBlob).not.toHaveBeenCalled();
    expect(h.controller.getSnapshot()).toMatchObject({ active: false, recorders: 1, timers: 0 });
    recorder.data('final'); recorder.finish(); oldOnStop.call(recorder as unknown as MediaRecorder, {} as Event);
    expect(onBlob).toHaveBeenCalledTimes(1); expect(await onBlob.mock.calls[0][0].text()).toBe('firstfinal');
    expect(onBlob.mock.calls[0][0].type).toBe('video/webm');
    expect(recorder.onstop).toBeNull(); expect(recorder.ondataavailable).toBeNull(); expect(recorder.onerror).toBeNull();
    expectEmpty(h.controller, h.platform);
  });
  it('preserves a pending final blob through repeated finishRecording stops until onstop', async () => {
    const h = harness(); await ready(h); const onBlob = vi.fn(); h.controller.startRecording(onBlob);
    const recorder = h.recorders[0]; recorder.data('before');
    h.controller.stop({ finishRecording: true }); h.controller.stop({ finishRecording: true });
    expect(recorder.stop).toHaveBeenCalledTimes(1); expect(h.poses[0].close).toHaveBeenCalledTimes(1);
    h.streams[0].tracks.forEach(track => expect(track.stop).toHaveBeenCalledTimes(1));
    expect(h.controller.getSnapshot()).toMatchObject({ active: false, recorders: 1, recordingChunks: 1 });
    recorder.data('after'); recorder.finish();
    expect(onBlob).toHaveBeenCalledTimes(1); expect(await onBlob.mock.calls[0][0].text()).toBe('beforeafter');
    expectEmpty(h.controller, h.platform);
  });
  it('default stop discards a pending final blob even after repeated finishRecording stops', async () => {
    const h = harness(); await ready(h); const onBlob = vi.fn(); h.controller.startRecording(onBlob);
    const recorder = h.recorders[0]; const stop = recorder.onstop!;
    h.controller.stop({ finishRecording: true }); h.controller.stop({ finishRecording: true }); h.controller.stop();
    recorder.data('late'); stop.call(recorder as unknown as MediaRecorder, {} as Event); recorder.finish();
    expect(onBlob).not.toHaveBeenCalled(); expect(recorder.stop).toHaveBeenCalledTimes(1); expectEmpty(h.controller, h.platform);
  });
  it('waits until all tracks stopped when recorder final events happen synchronously during stream stop', async () => {
    const h = harness(); await ready(h); const onBlob = vi.fn((_blob: Blob) => {
      h.streams[0].tracks.forEach(track => expect(track.readyState).toBe('ended'));
    });
    h.controller.startRecording(onBlob); const recorder = h.recorders[0];
    h.streams[0].tracks[0].stop.mockImplementation(() => {
      h.streams[0].tracks[0].readyState = 'ended'; recorder.data('sync'); recorder.finish();
    });
    h.controller.stop({ finishRecording: true }); expect(onBlob).toHaveBeenCalledTimes(1);
    expect(await onBlob.mock.calls[0][0].text()).toBe('sync'); expectEmpty(h.controller, h.platform);
  });
  it('default stop discards chunks and even manually retained late recorder handlers', async () => {
    const h = harness(); await ready(h); const onBlob = vi.fn(); h.controller.startRecording(onBlob);
    const recorder = h.recorders[0]; recorder.data('discard'); const data = recorder.ondataavailable!; const stop = recorder.onstop!;
    h.controller.stop(); data.call(recorder as unknown as MediaRecorder, { data: new Blob(['late']) } as BlobEvent);
    stop.call(recorder as unknown as MediaRecorder, {} as Event); recorder.finish();
    expect(onBlob).not.toHaveBeenCalled(); expect(recorder.stop).toHaveBeenCalledTimes(1); expectEmpty(h.controller, h.platform);
  });
  it.each(['next start', 'unmount stop'])('discards pending finish callbacks on %s', async action => {
    const h = harness(); await ready(h); const onBlob = vi.fn(); h.controller.startRecording(onBlob);
    const recorder = h.recorders[0]; const stop = recorder.onstop!; h.controller.stop({ finishRecording: true });
    if (action === 'next start') await ready(h); else h.controller.stop();
    recorder.data('late'); stop.call(recorder as unknown as MediaRecorder, {} as Event); recorder.finish();
    expect(onBlob).not.toHaveBeenCalled(); expect(recorder.onstop).toBeNull(); expect(recorder.ondataavailable).toBeNull();
    h.controller.stop(); expectEmpty(h.controller, h.platform);
  });
  it('handles constructor, start, stop and recorder event errors without orphaned resources', async () => {
    const onError = vi.fn(); const onBlob = vi.fn();
    const factory = harness({ createRecorder: () => { throw new Error('unsupported'); } }); await ready(factory);
    expect(factory.controller.startRecording(onBlob, onError)).toBe(false); expect(onError).toHaveBeenCalledTimes(1); factory.controller.stop();
    for (const kind of ['start', 'stop', 'event'] as const) {
      const h = harness(); await ready(h); const recorder = new FakeRecorder();
      h.deps.createRecorder = () => recorder;
      if (kind === 'start') recorder.start.mockImplementation(() => { throw new Error('start'); });
      if (kind === 'stop') recorder.stop.mockImplementation(() => { throw new Error('stop'); });
      expect(h.controller.startRecording(onBlob, onError)).toBe(kind !== 'start');
      if (kind === 'event') recorder.error();
      h.controller.stop({ finishRecording: true }); h.controller.stop(); expectEmpty(h.controller, h.platform);
      expect(recorder.onstop).toBeNull(); expect(recorder.onerror).toBeNull();
    }
    expect(onBlob).not.toHaveBeenCalled(); expect(onError).toHaveBeenCalledTimes(4);
  });
  it('clears handlers after an externally stopped recorder without delivering an unauthorized blob', async () => {
    const h = harness(); await ready(h); const onBlob = vi.fn(); h.controller.startRecording(onBlob);
    h.recorders[0].finish(); expect(h.controller.getSnapshot().recorders).toBe(0); expect(onBlob).not.toHaveBeenCalled();
    expect(h.recorders[0].onstop).toBeNull(); h.controller.stop(); expectEmpty(h.controller, h.platform);
  });
});

// Move the injected monotonic clock WITHOUT servicing FakePlatform timers. This
// reproduces synchronous WASM/main-thread stalls followed by promise callbacks.
describe('camera elapsed deadlines with delayed browser timers', () => {
  it.each(['getUserMedia', 'play', 'initialize'] as const)('rejects an expired %s continuation before timer callbacks run', async stage => {
    const wait = deferred<any>();
    const pose = new FakePose();
    if (stage === 'initialize') pose.initialize.mockImplementation(() => wait.promise);
    const lateStream = fakeStream();
    const h = harness({ createPose: () => pose, ...(stage === 'getUserMedia' ? { getUserMedia: () => wait.promise } : {}) });
    if (stage === 'play') vi.mocked(h.video!.play).mockImplementation(() => wait.promise);
    const start = h.controller.start();
    await flush();
    h.platform.time = CAMERA_ACQUISITION_LIMITS.startupTimeoutMs + 1;
    wait.resolve(stage === 'getUserMedia' ? lateStream.stream : undefined);
    await flush();
    expect(await start).toBe(false);
    expect(h.controller.getSnapshot().phase).toBe('failed');
    expect(h.onResult).not.toHaveBeenCalled();
    expectEmpty(h.controller, h.platform);
    if (stage === 'getUserMedia') lateStream.tracks.forEach(track => expect(track.stop).toHaveBeenCalledOnce());
    else h.streams[0].tracks.forEach(track => expect(track.stop).toHaveBeenCalledOnce());
    expect(pose.close).toHaveBeenCalledTimes(stage === 'initialize' ? 1 : 0);
  });

  it('rejects an expired first valid callback even if its deadline timer has not fired', async () => {
    const h = harness();
    const start = h.controller.start(); await flush();
    h.platform.time = CAMERA_ACQUISITION_LIMITS.firstValidTimeoutMs + 1;
    h.poses[0].emit(); await flush();
    expect(await start).toBe(false);
    expect(h.onResult).not.toHaveBeenCalled();
    expect(h.onState.mock.calls.some(([state]) => state.phase === 'ready')).toBe(false);
    expectEmpty(h.controller, h.platform);
  });

  it('anchors the first-result window at initialization, clipped by the overall deadline', async () => {
    const init = deferred<void>(), pose = new FakePose();
    pose.initialize.mockImplementation(() => init.promise);
    const h = harness({ createPose: () => pose });
    const start = h.controller.start(); await flush();
    h.platform.time = 10_000; init.resolve(); await flush();
    h.platform.time = 35_000; pose.emit();
    expect(await start).toBe(true);
    h.controller.stop(); expectEmpty(h.controller, h.platform);
  });

  it('allows a bounded 23-second cold inference, then applies the 8-second steady-state send bound', async () => {
    const h = harness(), flight = deferred<void>();
    const start = h.controller.start(); await flush();
    h.poses[0].send.mockImplementation(() => flight.promise);
    h.platform.tick(); h.platform.time += 23_300;
    h.poses[0].emit(); expect(await start).toBe(true);
    flight.resolve(); await flush();
    expect(h.onResult).toHaveBeenCalledOnce();
    const steady = deferred<void>(); h.poses[0].send.mockImplementation(() => steady.promise);
    h.platform.tick(); h.platform.time += CAMERA_ACQUISITION_LIMITS.sendTimeoutMs + 1;
    h.poses[0].emit();
    expect(h.controller.getSnapshot().phase).toBe('failed');
    expect(h.onResult).toHaveBeenCalledOnce();
    steady.resolve(); await flush(); expectEmpty(h.controller, h.platform);
  });

  it.each(['resolve', 'reject'] as const)('fails closed when an expired send settles via %s before its timer runs', async outcome => {
    const h = harness(); await ready(h);
    const wait = deferred<void>(); h.poses[0].send.mockImplementation(() => wait.promise);
    h.platform.tick(); h.platform.time += CAMERA_ACQUISITION_LIMITS.sendTimeoutMs + 1;
    if (outcome === 'resolve') wait.resolve(); else wait.reject(new Error('late inference error'));
    await flush();
    expect(h.controller.getSnapshot()).toMatchObject({ phase: 'failed', ready: false });
    expect(h.onResult).toHaveBeenCalledOnce();
    expectEmpty(h.controller, h.platform);
  });
});
