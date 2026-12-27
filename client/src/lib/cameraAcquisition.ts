import { hasValidPoseFrames } from './captureSafety';

export type CameraAcquisitionPhase = 'idle' | 'starting' | 'tracking' | 'ready' | 'failed' | 'stopped';
export interface CameraAcquisitionState {
  phase: CameraAcquisitionPhase;
  error: string | null;
}
export interface CameraPose {
  setOptions?: (options: any) => void;
  onResults: (callback: (results: any) => void) => void;
  initialize: () => Promise<void>;
  send: (input: { image: HTMLVideoElement }) => Promise<void>;
  close: () => Promise<void> | void;
}
export type CameraTimerHandle = ReturnType<typeof globalThis.setTimeout> | number;
export type CameraRecorder = Pick<MediaRecorder,
  'state' | 'mimeType' | 'start' | 'stop' | 'ondataavailable' | 'onstop' | 'onerror'>;
export interface CameraAcquisitionDependencies {
  getUserMedia: () => Promise<MediaStream>;
  /** Supply a version-compatible locateFile URL in this factory. */
  createPose: () => CameraPose;
  /** Runs after ownership is captured, so a thrown setOptions call cannot leak the pose. */
  configurePose?: (pose: CameraPose) => void;
  getVideo: () => HTMLVideoElement | null;
  onState: (state: CameraAcquisitionState) => void;
  onResult: (results: any, latencyMs: number) => void;
  onFrame: (now: number) => void;
  now?: () => number;
  setTimeout?: (callback: () => void, ms: number) => CameraTimerHandle;
  clearTimeout?: (handle: CameraTimerHandle) => void;
  requestAnimationFrame?: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame?: (handle: number) => void;
  startupTimeoutMs?: number;
  firstValidTimeoutMs?: number;
  sendTimeoutMs?: number;
  createRecorder?: (stream: MediaStream, options?: MediaRecorderOptions) => CameraRecorder;
  isRecorderTypeSupported?: (type: string) => boolean;
}
export const CAMERA_ACQUISITION_LIMITS = Object.freeze({
	startupTimeoutMs: 45_000,
	firstValidTimeoutMs: 30_000,
  sendTimeoutMs: 8_000,
  consecutiveSendFailures: 3,
});
export const CAMERA_ACQUISITION_ERRORS = Object.freeze({
  permission: 'Camera permission was denied. Allow camera access in your browser and try again.',
  noCamera: 'No camera was found. Connect a camera and try again.',
  model: 'The movement tracking model could not start. Please try again.',
  tracking: 'Movement tracking is unavailable. Keep your full body in view and try again.',
  unavailable: 'The camera is unavailable. Check that it is connected and not in use, then try again.',
});
export interface CameraAcquisitionSnapshot extends CameraAcquisitionState {
  generation: number;
  active: boolean;
  ready: boolean;
  pendingStart: boolean;
  initialized: boolean;
  streams: number;
  tracks: number;
  poses: number;
  raf: number;
  timers: number;
  recorders: number;
  recordingChunks: number;
  inFlight: number;
  consecutiveSendFailures: number;
  videoAttached: boolean;
}
export interface CameraAcquisition {
  start(): Promise<boolean>;
  stop(options?: { finishRecording?: boolean }): void;
  isReady(): boolean;
  isActive(): boolean;
  schedule(callback: () => void, ms: number): CameraTimerHandle | null;
  clearTimer(handle: CameraTimerHandle | null): void;
  startRecording(onBlob: (blob: Blob) => void, onError?: (error: unknown) => void): boolean;
  getSnapshot(): CameraAcquisitionSnapshot;
}

type Send = { started: number; deadline: number; timer: CameraTimerHandle | null };
type Attempt = {
	id: number;
	started: number;
	startupDeadline: number;
	firstValidDeadline: number;
	initializedAt: number | null;
	active: boolean;
  ready: boolean;
  initialized: boolean;
  pending: boolean;
  promise: Promise<boolean>;
  resolve: (ready: boolean) => void;
  stream: MediaStream | null;
  tracks: MediaStreamTrack[];
  ended: Map<MediaStreamTrack, () => void>;
  pose: CameraPose | null;
  video: HTMLVideoElement | null;
  raf: number | null;
  startupTimer: CameraTimerHandle | null;
  validTimer: CameraTimerHandle | null;
  send: Send | null;
  failures: number;
};
type Recording = {
  attempt: Attempt;
  recorder: CameraRecorder;
  chunks: Blob[];
  onBlob: ((blob: Blob) => void) | null;
  onError: ((error: unknown) => void) | null;
  finishing: boolean;
  streamStopped: boolean;
  stopSeen: boolean;
  stopRequested: boolean;
};

/** Non-React owner. stop() invalidates continuations synchronously; start() never rejects. */
export function createCameraAcquisition(deps: CameraAcquisitionDependencies): CameraAcquisition {
  const now = deps.now ?? (() => globalThis.performance.now());
  const setTimer = deps.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const cancelTimer = deps.clearTimeout ?? (handle => globalThis.clearTimeout(handle));
  const requestFrame = deps.requestAnimationFrame ?? (fn => globalThis.requestAnimationFrame(fn));
  const cancelFrame = deps.cancelAnimationFrame ?? (handle => globalThis.cancelAnimationFrame(handle));
  const timers = new Map<CameraTimerHandle, Attempt>();
  const stoppedTracks = new WeakSet<MediaStreamTrack>();
  const closedPoses = new WeakSet<CameraPose>();
  let state: CameraAcquisitionState = { phase: 'idle', error: null };
  let generation = 0;
  let current: Attempt | null = null;
  let recording: Recording | null = null;

  // Application callbacks (including accidentally async ones) must not escape the owner.
  function safely(callback: (() => unknown) | undefined) {
    if (!callback) return;
    try { void Promise.resolve(callback()).catch(() => {}); } catch { /* Consumer callback. */ }
  }
  function live(attempt: Attempt) { return current === attempt && attempt.active; }
  function emit(phase: CameraAcquisitionPhase, error: string | null = null) {
    state = { phase, error };
    safely(() => deps.onState({ ...state }));
  }
  function settle(attempt: Attempt, ready: boolean) {
    if (!attempt.pending) return;
    attempt.pending = false;
    attempt.resolve(ready);
  }
  function clearTimer(handle: CameraTimerHandle | null) {
    if (handle === null || !timers.has(handle)) return;
    timers.delete(handle);
    try { cancelTimer(handle); } catch { /* Best-effort platform cleanup. */ }
  }
  function scheduleFor(attempt: Attempt, callback: () => void, ms: number) {
    if (!live(attempt)) return null;
    const handle = setTimer(() => {
      timers.delete(handle);
      if (live(attempt)) safely(callback);
    }, ms);
    timers.set(handle, attempt);
    return handle;
  }
  function stopTracks(tracks: MediaStreamTrack[]) {
    for (const track of tracks) {
      if (stoppedTracks.has(track)) continue;
      stoppedTracks.add(track); // Set before stop(), which can synchronously dispatch ended.
      try { track.stop(); } catch { /* Stop the remaining tracks even if one fails. */ }
    }
  }
  function closePose(pose: CameraPose) {
    if (closedPoses.has(pose)) return;
    closedPoses.add(pose);
    safely(() => pose.close());
  }
  function clearRecording(owner: Recording) {
    if (recording === owner) recording = null;
    owner.recorder.ondataavailable = null;
    owner.recorder.onstop = null;
    owner.recorder.onerror = null;
    owner.chunks.length = 0;
    owner.onBlob = null;
    owner.onError = null;
  }
  function requestRecorderStop(owner: Recording) {
    if (owner.stopRequested) return;
    owner.stopRequested = true;
    try {
      if (owner.recorder.state !== 'inactive') owner.recorder.stop();
    } catch (error) {
      const callback = owner.onError;
      clearRecording(owner);
      safely(() => callback?.(error));
    }
  }
  function discardRecording(owner: Recording) {
    clearRecording(owner); // Remove handlers before stop(), including synchronous fake events.
    requestRecorderStop(owner);
  }
  function finishRecording(owner: Recording) {
    if (recording !== owner || !owner.finishing || !owner.streamStopped || !owner.stopSeen) return;
    const callback = owner.onBlob;
    const mimeType = owner.recorder.mimeType || owner.chunks[0]?.type || 'video/webm';
    let blob: Blob;
    try { blob = new Blob(owner.chunks, { type: mimeType }); }
    catch (error) {
      const onError = owner.onError;
      clearRecording(owner);
      safely(() => onError?.(error));
      return;
    }
    clearRecording(owner); // Reentrant callbacks and duplicate onstop cannot deliver twice.
    safely(() => callback?.(blob));
  }
  function release(attempt: Attempt, finish: boolean) {
    attempt.active = false;
    if (current === attempt) current = null;
    settle(attempt, false);
    const owner = recording?.attempt === attempt ? recording : null;
    if (owner) {
      if (finish) owner.finishing = true;
      else discardRecording(owner);
    }
    if (attempt.raf !== null) {
      try { cancelFrame(attempt.raf); } catch { /* Platform cleanup. */ }
      attempt.raf = null;
    }
    timers.forEach((timerOwner, handle) => { if (timerOwner === attempt) clearTimer(handle); });
    attempt.send = null;
    attempt.ended.forEach((listener, track) => {
      try { track.removeEventListener('ended', listener); } catch { /* Platform cleanup. */ }
    });
    attempt.ended.clear();
    if (attempt.video && attempt.video.srcObject === attempt.stream) {
      try { attempt.video.pause(); } catch { /* Detached elements may reject pause. */ }
      try { attempt.video.srcObject = null; } catch { /* Platform cleanup. */ }
    }
    stopTracks(attempt.tracks);
    attempt.tracks = [];
    attempt.stream = null;
    attempt.video = null;
    if (attempt.pose) closePose(attempt.pose);
    attempt.pose = null;
    if (owner && finish && recording === owner) {
      owner.streamStopped = true;
      requestRecorderStop(owner);
      finishRecording(owner);
    }
  }
  function fail(attempt: Attempt, message: string) {
    if (!live(attempt)) return;
    release(attempt, false);
    if (!current && generation === attempt.id) emit('failed', message);
  }
  function cameraError(error: unknown) {
    const name = (error as { name?: string } | null)?.name;
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') return CAMERA_ACQUISITION_ERRORS.permission;
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return CAMERA_ACQUISITION_ERRORS.noCamera;
    return CAMERA_ACQUISITION_ERRORS.unavailable;
  }
	function markReady(attempt: Attempt) {
		if (!live(attempt) || !attempt.initialized || attempt.ready) return;
		if (now() >= Math.min(attempt.startupDeadline, attempt.firstValidDeadline)) {
			fail(attempt, CAMERA_ACQUISITION_ERRORS.tracking);
			return;
		}
		attempt.ready = true;
    clearTimer(attempt.startupTimer);
    clearTimer(attempt.validTimer);
    emit('ready');
  }
	function results(attempt: Attempt, result: any) {
		if (!live(attempt) || !attempt.initialized) return;
		const deadline = attempt.send?.deadline ?? (!attempt.ready
			? Math.min(attempt.startupDeadline, attempt.firstValidDeadline) : Infinity);
		if (now() >= deadline) {
			fail(attempt, CAMERA_ACQUISITION_ERRORS.tracking);
			return;
		}
    // The exact same minimum-data predicate used by finalization, never a scoring gate.
    try {
      if (hasValidPoseFrames([{ landmarks: result?.poseLandmarks }])) markReady(attempt);
    } catch { /* Malformed third-party result. */ }
    if (!live(attempt)) return;
    const latency = attempt.send ? Math.max(0, now() - attempt.send.started) : 0;
    safely(() => deps.onResult(result, latency));
    if (live(attempt) && attempt.ready) settle(attempt, true);
  }
  function send(attempt: Attempt) {
    if (!live(attempt) || attempt.send || !attempt.initialized || !attempt.pose || !attempt.video) return;
    const pose = attempt.pose;
    const video = attempt.video; // Never reread a mutable application ref during inference.
    if (video.readyState < 2) return;
		const started = now();
		const deadline = attempt.ready
			? started + (deps.sendTimeoutMs ?? CAMERA_ACQUISITION_LIMITS.sendTimeoutMs)
			: Math.min(attempt.startupDeadline, attempt.firstValidDeadline);
		if (started >= deadline) { fail(attempt, CAMERA_ACQUISITION_ERRORS.tracking); return; }
		const flight: Send = { started, deadline, timer: null };
    attempt.send = flight;
    flight.timer = scheduleFor(attempt, () => {
      if (attempt.send !== flight) return;
      // A timed-out send cannot be cancelled. Fail closed instead of overlapping it with a retry.
      fail(attempt, CAMERA_ACQUISITION_ERRORS.tracking);
		}, Math.max(0, deadline - started));
		const complete = (failed: boolean) => {
			if (!live(attempt) || attempt.send !== flight) return;
			if (now() >= deadline) { fail(attempt, CAMERA_ACQUISITION_ERRORS.tracking); return; }
			clearTimer(flight.timer);
      attempt.send = null;
      attempt.failures = failed ? attempt.failures + 1 : 0;
      if (attempt.failures >= CAMERA_ACQUISITION_LIMITS.consecutiveSendFailures) {
        fail(attempt, CAMERA_ACQUISITION_ERRORS.tracking);
      }
    };
    try {
      void Promise.resolve(pose.send({ image: video }))
        .then(() => complete(false), () => complete(true))
        .catch(() => fail(attempt, CAMERA_ACQUISITION_ERRORS.tracking));
    }
    catch { complete(true); }
  }
  function frame(attempt: Attempt, timestamp: number) {
    if (!live(attempt)) return;
    // Schedule first: display/countdown callbacks run at browser cadence even during slow sends.
    attempt.raf = null;
    try { attempt.raf = requestFrame(next => frame(attempt, next)); }
    catch { fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable); return; }
    safely(() => deps.onFrame(timestamp));
    if (live(attempt)) {
      try { send(attempt); } catch { fail(attempt, CAMERA_ACQUISITION_ERRORS.tracking); }
    }
  }
  async function acquire(attempt: Attempt) {
    let stream: MediaStream;
    try { stream = await deps.getUserMedia(); }
    catch (error) { fail(attempt, cameraError(error)); return; }
		if (!live(attempt)) {
			stopTracks(stream.getTracks()); // Cancelled/expired getUserMedia still owns its late stream.
			return;
		}
		if (now() >= attempt.startupDeadline) { stopTracks(stream.getTracks()); fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable); return; }
    attempt.stream = stream;
    attempt.tracks = stream.getTracks();
    if (!attempt.tracks.length) { fail(attempt, CAMERA_ACQUISITION_ERRORS.noCamera); return; }
    for (const track of attempt.tracks) {
      const ended = () => fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable);
      attempt.ended.set(track, ended);
      track.addEventListener('ended', ended);
      if (track.readyState === 'ended') { fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable); return; }
    }
    try {
      const video = deps.getVideo();
      if (!video) { fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable); return; }
      attempt.video = video;
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
		} catch { fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable); return; }
		if (!live(attempt)) return;
		if (now() >= attempt.startupDeadline) { fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable); return; }
    try {
      const pose = deps.createPose();
      if (!live(attempt)) { closePose(pose); return; }
      attempt.pose = pose;
      deps.configurePose?.(pose);
      if (!live(attempt)) return;
      pose.onResults(result => results(attempt, result));
      await pose.initialize();
		} catch { fail(attempt, CAMERA_ACQUISITION_ERRORS.model); return; }
		if (!live(attempt)) return;
			if (now() >= attempt.startupDeadline) { fail(attempt, CAMERA_ACQUISITION_ERRORS.model); return; }
			attempt.initialized = true;
			attempt.initializedAt = now();
			attempt.firstValidDeadline = Math.min(attempt.startupDeadline,
				attempt.initializedAt + (deps.firstValidTimeoutMs ?? CAMERA_ACQUISITION_LIMITS.firstValidTimeoutMs));
			attempt.validTimer = scheduleFor(attempt,
				() => fail(attempt, CAMERA_ACQUISITION_ERRORS.tracking),
				Math.max(0, attempt.firstValidDeadline - now()));
    emit('tracking');
    if (!live(attempt)) return;
    try { attempt.raf = requestFrame(timestamp => frame(attempt, timestamp)); }
    catch { fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable); }
  }

  const api: CameraAcquisition = {
    start() {
      // A new start must never publish the previous recording's delayed final blob.
      if (recording?.finishing) discardRecording(recording);
      if (current?.pending) return current.promise;
      if (current?.ready) {
        let video: HTMLVideoElement | null = null;
        try { video = deps.getVideo(); } catch { /* Reacquire below. */ }
        if (video === current.video && video?.srcObject === current.stream) return Promise.resolve(true);
        // A changed element is safely reacquired, including when an old send is still pending.
        release(current, false);
      }
      if (current) return current.promise; // A recorder-error callback may have reentered start().
      let resolve!: (ready: boolean) => void;
      const promise = new Promise<boolean>(done => { resolve = done; });
		const started = now();
		const attempt: Attempt = {
			id: ++generation, started, startupDeadline: started + (deps.startupTimeoutMs ?? CAMERA_ACQUISITION_LIMITS.startupTimeoutMs),
			firstValidDeadline: Infinity,
			initializedAt: null, active: true, ready: false, initialized: false, pending: true,
        promise, resolve, stream: null, tracks: [], ended: new Map(), pose: null,
        video: null, raf: null, startupTimer: null, validTimer: null, send: null, failures: 0,
      };
      current = attempt;
      try {
        attempt.startupTimer = scheduleFor(attempt, () => fail(attempt,
          attempt.initialized ? CAMERA_ACQUISITION_ERRORS.tracking :
            attempt.pose ? CAMERA_ACQUISITION_ERRORS.model : CAMERA_ACQUISITION_ERRORS.unavailable),
        deps.startupTimeoutMs ?? CAMERA_ACQUISITION_LIMITS.startupTimeoutMs);
        emit('starting');
        if (live(attempt)) void acquire(attempt).catch(() => fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable));
      } catch { fail(attempt, CAMERA_ACQUISITION_ERRORS.unavailable); }
      return promise;
    },
    stop(options) {
      const stoppedGeneration = generation;
      if (current) release(current, options?.finishRecording === true);
      if (recording && options?.finishRecording !== true) discardRecording(recording);
      if (!current && generation === stoppedGeneration) emit('stopped');
    },
    isReady: () => !!current?.active && current.ready,
    isActive: () => !!current?.active,
    schedule(callback, ms) { return current ? scheduleFor(current, callback, ms) : null; },
    clearTimer,
    startRecording(onBlob, onError) {
      const attempt = current;
      if (!attempt?.active || !attempt.ready || !attempt.stream || recording) return false;
      let owner: Recording | null = null;
      try {
        const supported = deps.isRecorderTypeSupported ?? (type =>
          typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type));
        const mimeType = ['video/webm', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8'].find(supported);
        const create = deps.createRecorder ?? ((stream, options) => new MediaRecorder(stream, options));
        const recorder = create(attempt.stream, mimeType ? { mimeType } : undefined);
        if (!live(attempt)) { safely(() => { if (recorder.state !== 'inactive') recorder.stop(); }); return false; }
        owner = { attempt, recorder, chunks: [], onBlob, onError: onError ?? null,
          finishing: false, streamStopped: false, stopSeen: false, stopRequested: false };
        const captured = owner;
        recording = owner;
        recorder.ondataavailable = event => {
          if (recording !== captured || (!captured.finishing && !live(attempt))) return;
          if (event.data?.size > 0) captured.chunks.push(event.data);
        };
        recorder.onstop = () => {
          if (recording !== captured) return;
          captured.stopSeen = true;
          if (captured.finishing) finishRecording(captured);
          else clearRecording(captured);
        };
        recorder.onerror = error => {
          if (recording !== captured) return;
          const callback = captured.onError;
          discardRecording(captured);
          safely(() => callback?.(error));
        };
        recorder.start();
        return recording === captured && live(attempt);
      } catch (error) {
        if (owner) discardRecording(owner);
        safely(() => onError?.(error));
        return false;
      }
    },
    getSnapshot() {
      const attempt = current;
      return {
        ...state, generation, active: !!attempt?.active, ready: !!attempt?.ready,
        pendingStart: !!attempt?.pending, initialized: !!attempt?.initialized,
        streams: attempt?.stream ? 1 : 0, tracks: attempt?.tracks.length ?? 0,
        poses: attempt?.pose ? 1 : 0, raf: attempt?.raf !== null && attempt?.raf !== undefined ? 1 : 0,
        timers: timers.size, recorders: recording ? 1 : 0, recordingChunks: recording?.chunks.length ?? 0,
        inFlight: attempt?.send ? 1 : 0, consecutiveSendFailures: attempt?.failures ?? 0,
        videoAttached: !!attempt?.stream && attempt.video?.srcObject === attempt.stream,
      };
    },
  };
  return api;
}
