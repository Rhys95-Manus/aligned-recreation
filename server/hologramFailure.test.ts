import React, { useEffect } from 'react';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Hologram3D from '../client/src/components/Hologram3D';
import ProductionHologram from '../client/src/components/ProductionHologram';
import MotionReferencePanel from '../client/src/components/MotionReferencePanel';
import Replay from '../client/src/pages/Replay';
import { createHologramLoadAttempt } from '../client/src/lib/hologramLoadAttempt';

const runtime = vi.hoisted(() => ({
  hooks: null as any,
  rendererError: null as Error | null,
  legacyLoads: [] as { url: string; complete: (gltf: any) => void; progress: (xhr: any) => void; error: (reason: unknown) => void }[],
  gltfAsync: vi.fn(),
  fbxAsync: vi.fn(),
  prepare: vi.fn(),
}));

// Execute actual component effects without adding a DOM/WebGL test dependency.
// Mock hook scheduling, renderer, network loaders, retarget fixture, and Replay storage.
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useRef: (value: unknown) => runtime.hooks.useRef(value),
    useState: (value: unknown) => runtime.hooks.useState(value),
    useEffect: (effect: () => unknown, deps?: unknown[]) => runtime.hooks.useEffect(effect, deps),
  };
});
vi.mock('three', async importOriginal => {
  const actual = await importOriginal<typeof import('three')>();
  return {
    ...actual,
    WebGLRenderer: class {
      domElement = {
        id: '', dataset: {} as Record<string, string>, style: {} as Record<string, string>,
        addEventListener: vi.fn(), removeEventListener: vi.fn(), setPointerCapture: vi.fn(), remove: vi.fn(),
      };
      constructor() { if (runtime.rendererError) throw runtime.rendererError; }
      setSize = vi.fn();
      setPixelRatio = vi.fn();
      render = vi.fn();
      dispose = vi.fn();
    },
  };
});
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    load(url: string, complete: (gltf: any) => void, progress: (xhr: any) => void, error: (reason: unknown) => void) {
      runtime.legacyLoads.push({ url, complete, progress, error });
    }
    loadAsync(url: string) { return runtime.gltfAsync(url); }
  },
}));
vi.mock('three/examples/jsm/loaders/FBXLoader.js', () => ({
  FBXLoader: class { loadAsync(url: string) { return runtime.fbxAsync(url); } },
}));
vi.mock('../client/src/lib/mocapPipeline', () => ({ prepareMocapClip: (...args: unknown[]) => runtime.prepare(...args) }));
// Keep Replay outside auth/TRPC effects; reference-only playback needs neither.
vi.mock('../client/src/hooks/useCloudStorage', () => ({
  useCloudStorage: () => ({ sessions: [], isAuthenticated: false }),
}));

class HookHarness {
  private slots: any[] = [];
  private cursor = 0;
  private effectCleanups: (() => void)[] = [];
  private effectMounts: (() => void)[] = [];
  private cleanups = new Map<number, () => void>();
  tree: any;
  constructor(private component: (props: any) => any, private props: any) {}
  useRef(value: unknown) {
    const index = this.cursor++;
    return this.slots[index] ??= { current: value };
  }
  useState(initial: unknown) {
    const index = this.cursor++;
    if (!(index in this.slots)) this.slots[index] = typeof initial === 'function' ? initial() : initial;
    return [this.slots[index], (next: any) => { this.slots[index] = typeof next === 'function' ? next(this.slots[index]) : next; }];
  }
  useEffect(effect: () => (() => void) | void, deps?: unknown[]) {
    const index = this.cursor++;
    const previous = this.slots[index];
    if (deps && previous && deps.length === previous.length && deps.every((value, i) => Object.is(value, previous[i]))) return;
    this.slots[index] = deps;
    this.effectCleanups.push(() => {
      const cleanup = this.cleanups.get(index);
      this.cleanups.delete(index);
      cleanup?.();
    });
    this.effectMounts.push(() => {
      const cleanup = effect();
      if (cleanup) this.cleanups.set(index, cleanup);
      else this.cleanups.delete(index);
    });
  }
  flushEffectCleanups() { this.effectCleanups.splice(0).forEach(cleanup => cleanup()); }
  flushEffectMounts() { this.effectMounts.splice(0).forEach(mount => mount()); }
  render({ deferEffects = false } = {}) {
    this.cursor = 0;
    runtime.hooks = this;
    try { this.tree = this.component(this.props); }
    finally { runtime.hooks = null; }
    const ref = this.tree?.ref ?? this.tree?.props?.ref;
    if (ref && !ref.current) ref.current = { clientWidth: 640, clientHeight: 480, appendChild: vi.fn(), removeChild: vi.fn() };
    if (!deferEffects) {
      // Preserve the original paired cleanup/setup order unless explicitly deferred.
      const cleanups = this.effectCleanups.splice(0);
      this.effectMounts.splice(0).forEach((mount, index) => { cleanups[index]?.(); mount(); });
    }
    return this.tree;
  }
  update(props: any, options?: { deferEffects?: boolean }) { this.props = props; return this.render(options); }
  unmount() {
    this.effectCleanups.length = 0;
    this.effectMounts.length = 0;
    this.cleanups.forEach(cleanup => cleanup());
    this.cleanups.clear();
  }
}

function findElement(tree: any, predicate: (node: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return undefined;
  if (Array.isArray(tree)) return tree.map(node => findElement(node, predicate)).find(Boolean);
  if (predicate(tree)) return tree;
  return findElement(tree.props?.children, predicate);
}
function model() {
  const scene = new THREE.Group();
  const armature = new THREE.Group();
  armature.name = 'Armature';
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshStandardMaterial());
  armature.add(mesh);
  scene.add(armature);
  return { scene, animations: [new THREE.AnimationClip('original', 2, [])] };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); }
const legacyProps = { landmarks: [], motionType: 'football_throw', pathname: '/replay/sports/football/throw', motionName: 'Throw' };
const rawProps = { landmarks: [], motionName: 'Driver Swing', pathname: '/replay/sports/golf/driver-swing' };

beforeEach(() => {
  runtime.legacyLoads.length = 0;
  runtime.rendererError = null;
  runtime.gltfAsync.mockReset().mockImplementation(() => new Promise(() => {}));
  runtime.fbxAsync.mockReset().mockImplementation(() => new Promise(() => {}));
  runtime.prepare.mockReset().mockImplementation((scene, fbx) => ({
    sourceRig: fbx, targetMesh: scene.children[0].children[0], clip: new THREE.AnimationClip('raw-fixture', 1.4, []),
  }));
  vi.stubGlobal('React', React);
  vi.stubGlobal('window', { devicePixelRatio: 1, location: { pathname: rawProps.pathname.replace('/replay/', '/analysis/') } });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('hook harness effect ordering', () => {
  it('preserves default paired effects and can defer cleanup separately from setup', () => {
    const order: string[] = [];
    const component = ({ attempt }: { attempt: number }) => {
      useEffect(() => {
        order.push(`setup ${attempt}`);
        return () => { order.push(`cleanup ${attempt}`); };
      }, [attempt]);
      useEffect(() => {
        order.push(`second setup ${attempt}`);
        return () => { order.push(`second cleanup ${attempt}`); };
      }, [attempt]);
      return null;
    };
    const parent = new HookHarness(component, { attempt: 0 });
    parent.render();
    parent.update({ attempt: 1 });
    const paired = ['setup 0', 'second setup 0', 'cleanup 0', 'setup 1', 'second cleanup 0', 'second setup 1'];
    expect(order).toEqual(paired);
    parent.update({ attempt: 2 }, { deferEffects: true });
    expect(order).toEqual(paired);
    parent.flushEffectCleanups();
    expect(order).toEqual([...paired, 'cleanup 1', 'second cleanup 1']);
    order.push('descendant synchronous setup');
    parent.flushEffectMounts();
    expect(order.slice(-5)).toEqual(['cleanup 1', 'second cleanup 1', 'descendant synchronous setup', 'setup 2', 'second setup 2']);
    parent.unmount();
    expect(order.slice(-2)).toEqual(['cleanup 2', 'second cleanup 2']);
  });
});

describe('terminal hologram load failures', () => {
  it('legacy loader failure reports once, clears loading, and cannot later report success', () => {
    const onLoadError = vi.fn(), onLoadComplete = vi.fn();
    const legacy = new HookHarness(Hologram3D, { ...legacyProps, onLoadError, onLoadComplete });
    legacy.render();
    const failure = new Error('model request failed');
    runtime.legacyLoads[0].error(failure);
    runtime.legacyLoads[0].error(failure);
    runtime.legacyLoads[0].complete(model());
    const tree = legacy.render();
    expect(onLoadError).toHaveBeenCalledOnce();
    expect(onLoadError).toHaveBeenCalledWith(failure);
    expect(onLoadComplete).not.toHaveBeenCalled();
    expect(findElement(tree, node => node.props?.role === 'alert')).toBeTruthy();
    expect(findElement(tree, node => node.props?.className?.includes('animate-pulse'))).toBeUndefined();
    legacy.unmount();
  });

  it('legacy renderer setup failure is terminal rather than escaping the effect', () => {
    const onLoadError = vi.fn();
    runtime.rendererError = new Error('WebGL unavailable');
    const legacy = new HookHarness(Hologram3D, { ...legacyProps, onLoadError });
    expect(() => legacy.render()).not.toThrow();
    expect(onLoadError).toHaveBeenCalledOnce();
    expect(onLoadError).toHaveBeenCalledWith(runtime.rendererError);
    expect(runtime.legacyLoads).toHaveLength(0);
    legacy.unmount();
  });

  it('uses the latest callback and ignores all legacy callbacks after unmount/retry', () => {
    const oldError = vi.fn(), latestError = vi.fn(), complete = vi.fn();
    const old = new HookHarness(Hologram3D, { ...legacyProps, onLoadError: oldError });
    old.render();
    old.update({ ...legacyProps, onLoadError: latestError, onLoadComplete: complete });
    old.unmount();
    runtime.legacyLoads[0].error(new Error('late failure'));
    runtime.legacyLoads[0].progress({ loaded: 1, total: 1 });
    runtime.legacyLoads[0].complete(model());
    expect(oldError).not.toHaveBeenCalled();
    expect(latestError).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    const retry = new HookHarness(Hologram3D, { ...legacyProps, onLoadComplete: complete });
    retry.render();
    runtime.legacyLoads[1].complete(model());
    expect(complete).toHaveBeenCalledOnce();
    retry.unmount();
  });

  it('reports to a changed callback without restarting a pending legacy request', () => {
    const oldError = vi.fn(), latestError = vi.fn();
    const legacy = new HookHarness(Hologram3D, { ...legacyProps, onLoadError: oldError });
    legacy.render();
    legacy.update({ ...legacyProps, onLoadError: latestError });
    expect(runtime.legacyLoads).toHaveLength(1);
    runtime.legacyLoads[0].error('network unavailable');
    expect(oldError).not.toHaveBeenCalled();
    expect(latestError.mock.calls[0][0]).toBeInstanceOf(Error);
    legacy.unmount();
  });

  it.each(['target', 'fbx', 'retarget'] as const)('RAW %s failure tries legacy; only final fallback failure propagates', async stage => {
    const failure = new Error(`${stage} failed`);
    runtime.gltfAsync.mockImplementation(() => stage === 'target' ? Promise.reject(failure) : Promise.resolve(model()));
    runtime.fbxAsync.mockImplementation(() => stage === 'fbx' ? Promise.reject(failure) : Promise.resolve(new THREE.Group()));
    if (stage === 'retarget') runtime.prepare.mockImplementation(() => { throw failure; });
    const onLoadError = vi.fn(), onLoadComplete = vi.fn();
    const adapter = new HookHarness(ProductionHologram, { ...rawProps, onLoadError, onLoadComplete });
    const rawElement = adapter.render();
    expect(rawElement.props.config).toBeTruthy();
    const raw = new HookHarness(rawElement.type, rawElement.props);
    raw.render();
    await flush();
    expect(onLoadError).not.toHaveBeenCalled();
    const fallbackTree = adapter.render();
    const fallback = findElement(fallbackTree, node => node.type === Hologram3D);
    expect(fallback).toBeTruthy();
    raw.unmount();
    const legacy = new HookHarness(fallback.type, fallback.props);
    legacy.render();
    runtime.legacyLoads[0].error(failure);
    expect(onLoadError).toHaveBeenCalledOnce();
    expect(onLoadError).toHaveBeenCalledWith(failure);
    expect(onLoadComplete).not.toHaveBeenCalled();
    legacy.unmount();
    adapter.unmount();
  });

  it('RAW renderer setup failure also goes through legacy before terminal error', () => {
    const onLoadError = vi.fn();
    runtime.rendererError = new Error('WebGL unavailable');
    const adapter = new HookHarness(ProductionHologram, { ...rawProps, onLoadError });
    const element = adapter.render();
    const raw = new HookHarness(element.type, element.props);
    expect(() => raw.render()).not.toThrow();
    expect(onLoadError).not.toHaveBeenCalled();
    const fallback = findElement(adapter.render(), node => node.type === Hologram3D);
    const legacy = new HookHarness(fallback.type, fallback.props);
    legacy.render();
    expect(onLoadError).toHaveBeenCalledOnce();
    legacy.unmount();
    raw.unmount();
    adapter.unmount();
  });

  it('RAW failure followed by successful legacy fallback is successful, not terminal', async () => {
    runtime.gltfAsync.mockRejectedValue(new Error('RAW unavailable'));
    const onLoadError = vi.fn(), onLoadComplete = vi.fn();
    const adapter = new HookHarness(ProductionHologram, { ...rawProps, onLoadError, onLoadComplete });
    const element = adapter.render();
    const raw = new HookHarness(element.type, element.props);
    raw.render();
    await flush();
    raw.unmount();
    const fallback = findElement(adapter.render(), node => node.type === Hologram3D);
    const legacy = new HookHarness(fallback.type, fallback.props);
    legacy.render();
    runtime.legacyLoads[0].complete(model());
    expect(onLoadComplete).toHaveBeenCalledOnce();
    expect(onLoadError).not.toHaveBeenCalled();
    legacy.unmount();
    adapter.unmount();
  });

  it('a fresh adapter remount retries RAW instead of keeping the old failed clip', async () => {
    runtime.gltfAsync.mockRejectedValue(new Error('first request failed'));
    const oldAdapter = new HookHarness(ProductionHologram, rawProps);
    const element = oldAdapter.render();
    const oldRaw = new HookHarness(element.type, element.props);
    oldRaw.render();
    await flush();
    expect(findElement(oldAdapter.render(), node => node.type === Hologram3D)).toBeTruthy();
    oldRaw.unmount();
    oldAdapter.unmount();
    runtime.gltfAsync.mockResolvedValue(model());
    runtime.fbxAsync.mockResolvedValue(new THREE.Group());
    const onLoadComplete = vi.fn(), onLoadError = vi.fn();
    const retry = new HookHarness(ProductionHologram, { ...rawProps, onLoadComplete, onLoadError });
    const retryElement = retry.render();
    expect(retryElement.props.config).toBeTruthy();
    const retryRaw = new HookHarness(retryElement.type, retryElement.props);
    retryRaw.render();
    await flush();
    expect(runtime.gltfAsync).toHaveBeenCalledTimes(2);
    expect(onLoadComplete).toHaveBeenCalledOnce();
    expect(onLoadError).not.toHaveBeenCalled();
    retryRaw.unmount();
    retry.unmount();
  });

  it.each(['resolve', 'reject'] as const)('ignores a late RAW target %s after unmount', async result => {
    const pending = deferred<any>();
    runtime.gltfAsync.mockReturnValue(pending.promise);
    const onLoadError = vi.fn(), onLoadComplete = vi.fn();
    const adapter = new HookHarness(ProductionHologram, { ...rawProps, onLoadError, onLoadComplete });
    const element = adapter.render();
    const raw = new HookHarness(element.type, element.props);
    raw.render();
    raw.unmount();
    const asset = model();
    const dispose = vi.spyOn((asset.scene.children[0].children[0] as THREE.Mesh).geometry, 'dispose');
    if (result === 'resolve') pending.resolve(asset);
    else pending.reject(new Error('late network error'));
    await flush();
    expect(onLoadComplete).not.toHaveBeenCalled();
    expect(onLoadError).not.toHaveBeenCalled();
    expect(runtime.fbxAsync).not.toHaveBeenCalled();
    expect(adapter.render().props.config).toBeTruthy();
    if (result === 'resolve') expect(dispose).toHaveBeenCalledOnce();
    adapter.unmount();
  });

  it('never times out a slow pending successful load', async () => {
    vi.useFakeTimers();
    const complete = vi.fn(), error = vi.fn();
    const legacy = new HookHarness(Hologram3D, { ...legacyProps, onLoadComplete: complete, onLoadError: error });
    legacy.render();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(complete).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    runtime.legacyLoads[0].complete(model());
    expect(complete).toHaveBeenCalledOnce();
    legacy.unmount();
    vi.useRealTimers();
  });

  it('allows a slow RAW load to finish successfully without fallback or a new deadline', async () => {
    vi.useFakeTimers();
    const pending = deferred<any>();
    runtime.gltfAsync.mockReturnValue(pending.promise);
    runtime.fbxAsync.mockResolvedValue(new THREE.Group());
    const onLoadComplete = vi.fn(), onLoadError = vi.fn();
    const adapter = new HookHarness(ProductionHologram, { ...rawProps, onLoadComplete, onLoadError });
    const element = adapter.render();
    const raw = new HookHarness(element.type, element.props);
    raw.render();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(adapter.render().props.config).toBeTruthy();
    expect(onLoadError).not.toHaveBeenCalled();
    pending.resolve(model());
    await flush();
    expect(onLoadComplete).toHaveBeenCalledOnce();
    expect(onLoadError).not.toHaveBeenCalled();
    raw.unmount();
    adapter.unmount();
  });
});

describe('motion reference failure and Retry UI', () => {
  it.each(['MotionReferencePanel', 'Replay'] as const)('preserves a synchronous football throw Retry failure between old cleanup and new setup in %s', view => {
    const isPanel = view === 'MotionReferencePanel';
    window.location.pathname = `${isPanel ? '/analysis' : '/replay'}/sports/football/throw`;
    const wrapper = new HookHarness(isPanel ? MotionReferencePanel : Replay, isPanel
      ? { motionName: 'Throw' }
      : { motionName: 'Throw', recordedFrames: [], professionalReference: null, onBack: vi.fn(), referenceOnly: true });
    const element = wrapper.render();
    const parent = new HookHarness(element.type, element.props);
    const original = findElement(parent.render(), node => node.type === ProductionHologram);
    const oldAdapter = new HookHarness(original.type, original.props);
    const oldElement = oldAdapter.render();
    expect(oldElement.type).toBe(Hologram3D); // Protected football throw stays on the real legacy path.
    const oldLegacy = new HookHarness(oldElement.type, oldElement.props);
    oldLegacy.render();
    expect(runtime.legacyLoads).toHaveLength(1);
    const oldLoad = runtime.legacyLoads[0];
    oldLoad.error(new Error('first football model request failed'));
    const failedTree = parent.render();
    expect(findElement(failedTree, node => node.props?.role === 'alert')).toBeTruthy();
    const retry = findElement(failedTree, node => node.props?.children === 'Retry');
    expect(retry).toBeTruthy();
    retry.props.onClick();
    // The click immediately invalidates the old attempt, even before render.
    original.props.onLoadComplete();
    original.props.onLoadError(new Error('stale error before Retry commit'));
    const retryTree = parent.render({ deferEffects: true });
    const next = findElement(retryTree, node => node.type === ProductionHologram);
    expect(next.key).not.toBe(original.key);
    expect(next.props.playbackProgress).toBe(0);
    expect(next.props.isPlaying).toBe(false);
    expect(findElement(retryTree, node => node.props?.role === 'alert')).toBeUndefined();
    oldLegacy.unmount();
    oldAdapter.unmount();

    // React passive ordering: render writes the NEW identity, then OLD parent
    // cleanup runs, then the NEW descendant can fail before NEW parent setup.
    parent.flushEffectCleanups();
    original.props.onLoadComplete();
    original.props.onLoadError(new Error('stale error after old parent cleanup'));
    runtime.rendererError = new Error('WebGL unavailable');
    const onLoadError = vi.fn(next.props.onLoadError);
    const nextAdapter = new HookHarness(next.type, { ...next.props, onLoadError });
    const nextElement = nextAdapter.render();
    expect(nextElement.type).toBe(Hologram3D);
    const nextLegacy = new HookHarness(nextElement.type, nextElement.props);
    expect(() => nextLegacy.render()).not.toThrow();
    expect(onLoadError).toHaveBeenCalledOnce();
    expect(onLoadError).toHaveBeenCalledWith(runtime.rendererError);
    expect(runtime.legacyLoads).toHaveLength(1); // Renderer failure is synchronous, before another request.
    parent.flushEffectMounts();

    const expectFailedRetry = (tree: any) => {
      expect(findElement(tree, node => node.props?.role === 'alert')).toBeTruthy();
      expect(findElement(tree, node => node.props?.children === 'Retry')).toBeTruthy();
      expect(findElement(tree, node => node.props?.role === 'status')).toBeUndefined();
      expect(findElement(tree, node => node.type === ProductionHologram).props.isPlaying).toBe(false);
      if (isPanel) {
        for (const label of ['Reference timeline', 'Reference view angle']) {
          expect(findElement(tree, node => node.props?.['aria-label'] === label).props.disabled).toBe(true);
        }
        expect(findElement(tree, node => node.props?.children === 'Play Reference').props.disabled).toBe(true);
      }
    };
    expectFailedRetry(parent.render());
    // Both stale parent callbacks and late unmounted-loader callbacks must leave
    // the new synchronous failure visible instead of restoring ready/playback.
    original.props.onLoadComplete();
    original.props.onLoadError(new Error('stale error after new parent setup'));
    oldLoad.progress({ loaded: 1, total: 1 });
    oldLoad.complete(model());
    oldLoad.error(new Error('late old loader error'));
    expectFailedRetry(parent.render());
    expect(onLoadError).toHaveBeenCalledOnce();
    nextLegacy.unmount();
    nextAdapter.unmount();
    parent.unmount();
    wrapper.unmount();
  });

  it('stops playback, disables controls, and starts a fresh key that ignores old callbacks', () => {
    const wrapper = new HookHarness(MotionReferencePanel, { motionName: 'Driver Swing' });
    const child = wrapper.render();
    const panel = new HookHarness(child.type, child.props);
    const tree = panel.render();
    const original = findElement(tree, node => node.type === ProductionHologram);
    original.props.onLoadComplete();
    let readyTree = panel.render();
    const play = findElement(readyTree, node => node.type === 'button');
    expect(play.props.disabled).toBe(false);
    play.props.onClick();
    panel.render();
    original.props.onLoadError(new Error('asset unavailable'));
    const failedTree = panel.render();
    expect(findElement(failedTree, node => node.props?.role === 'alert')).toBeTruthy();
    expect(findElement(failedTree, node => node.props?.['aria-label'] === 'Reference timeline').props.disabled).toBe(true);
    const retry = findElement(failedTree, node => node.type === 'button' && node.props.children === 'Retry');
    retry.props.onClick();
    // Even callbacks arriving between the click and remount are ignored.
    original.props.onLoadComplete();
    const retryTree = panel.render();
    const next = findElement(retryTree, node => node.type === ProductionHologram);
    expect(next.key).not.toBe(original.key);
    expect(next.props.playbackProgress).toBe(0);
    expect(next.props.isPlaying).toBe(false);
    original.props.onLoadError(new Error('stale failure'));
    expect(findElement(panel.render(), node => node.props?.role === 'alert')).toBeUndefined();
    next.props.onLoadComplete();
    readyTree = panel.render();
    expect(findElement(readyTree, node => node.props?.['aria-label'] === 'Reference timeline').props.disabled).toBe(false);
    panel.unmount();
    next.props.onLoadError(new Error('after unmount'));
    expect(findElement(panel.render(), node => node.props?.role === 'alert')).toBeUndefined();
    panel.unmount();
  });

  it('keys panel state by motion and route, without a passive loading-state reset', () => {
    const wrapper = new HookHarness(MotionReferencePanel, { motionName: 'Driver Swing' });
    const original = wrapper.render();
    const renamed = wrapper.update({ motionName: 'Golf Swing' });
    expect(renamed.key).not.toBe(original.key);
    const panel = new HookHarness(original.type, original.props);
    panel.render();
    const reference = findElement(panel.render(), node => node.type === ProductionHologram);
    reference.props.onLoadError(new Error('synchronous WebGL setup failure'));
    expect(findElement(panel.render(), node => node.props?.role === 'alert')).toBeTruthy();
    panel.unmount();
    wrapper.unmount();
  });
});

describe('load attempt terminal callback guard', () => {
  it('cancellation and duplicate settlement cannot contaminate a new attempt', () => {
    const onComplete = vi.fn(), onError = vi.fn();
    const old = createHologramLoadAttempt({ onComplete, onError });
    old.cancel();
    old.fail('late failure');
    old.complete();
    const fresh = createHologramLoadAttempt({ onComplete, onError });
    fresh.complete();
    fresh.fail('duplicate result');
    fresh.complete();
    expect(onComplete).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });
});
