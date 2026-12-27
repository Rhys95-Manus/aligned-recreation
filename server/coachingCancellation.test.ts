import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LiveCoachingOverlay from "../client/src/components/LiveCoachingOverlay";
import { createCoachingCycle } from "../client/src/lib/coachingCycle";
import { evaluateAllMetrics, getCoachingProfile } from "../client/src/data/coachingCues";
import { evaluateRepPhases, type FrameMetrics } from "../client/src/data/phaseCoaching";

const runtime = vi.hoisted(() => ({ hooks: null as any, location: "/analysis/sports/football/throw" }));

// Like hologramFailure.test.ts: execute the ACTUAL component/hooks with no new
// DOM/test-renderer dependency. Only hook scheduling and browser APIs are fake.
vi.mock("react", async importOriginal => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useRef: (value: unknown) => runtime.hooks.useRef(value),
    useState: (value: unknown) => runtime.hooks.useState(value),
    useEffect: (effect: () => unknown, deps?: unknown[]) => runtime.hooks.useEffect(effect, deps),
  };
});
vi.mock("wouter", () => ({ useLocation: () => [runtime.location, vi.fn()] }));

type Props = Parameters<typeof LiveCoachingOverlay>[0];
class HookHarness {
  private slots: any[] = [];
  private cursor = 0;
  private cleanups = new Map<number, () => void>();
  private effectCleanups: (() => void)[] = [];
  private effectMounts: (() => void)[] = [];
  stateWrites: unknown[] = [];
  tree: any;
  constructor(public props: Props) {}
  useRef(value: unknown) {
    const index = this.cursor++;
    return this.slots[index] ??= { current: value };
  }
  useState(initial: unknown) {
    const index = this.cursor++;
    if (!(index in this.slots)) this.slots[index] = typeof initial === "function" ? initial() : initial;
    return [this.slots[index], (next: any) => {
      const value = typeof next === "function" ? next(this.slots[index]) : next;
      this.slots[index] = value;
      this.stateWrites.push(value);
    }];
  }
  useEffect(effect: () => (() => void) | void, deps?: unknown[]) {
    const index = this.cursor++;
    const previous = this.slots[index];
    if (deps && previous && deps.length === previous.length && deps.every((value, i) => Object.is(value, previous[i]))) return;
    this.slots[index] = deps;
    this.effectCleanups.push(() => {
      this.cleanups.get(index)?.();
      this.cleanups.delete(index);
    });
    this.effectMounts.push(() => {
      const cleanup = effect();
      if (cleanup) this.cleanups.set(index, cleanup);
    });
  }
  render(deferEffects = false) {
    this.cursor = 0;
    runtime.hooks = this;
    try { this.tree = LiveCoachingOverlay(this.props); }
    finally { runtime.hooks = null; }
    if (!deferEffects) this.flushEffects();
    return this.tree;
  }
  flushEffects() {
    this.effectCleanups.splice(0).forEach(cleanup => cleanup());
    this.effectMounts.splice(0).forEach(mount => mount());
  }
  update(patch: Partial<Props>, deferEffects = false) {
    this.props = { ...this.props, ...patch };
    return this.render(deferEffects);
  }
  unmount() {
    this.effectCleanups.length = 0;
    this.effectMounts.length = 0;
    this.cleanups.forEach(cleanup => cleanup());
    this.cleanups.clear();
  }
}

class FakeUtterance {
  rate = 1;
  pitch = 1;
  volume = 1;
  voice: unknown;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}
const synthesis = {
  speaking: false,
  pending: false,
  getVoices: vi.fn(() => [{ name: "Google US English", lang: "en-US" }, { name: "Alternate", lang: "en-GB" }]),
  speak: vi.fn(),
  cancel: vi.fn(),
};
const mounted: HookHarness[] = [];
const context = { category: "sports", subcategory: "football", motionName: "Throw" };
const metrics = { hipRotation: 10, shoulderRotation: 50, rightElbowAngle: 90, spineAngle: 5 };
function mount(patch: Partial<Props> = {}) {
  const harness = new HookHarness({
    isActive: true, ownerId: 1, currentRep: 1, totalReps: 1,
    triggerFeedback: false, onComplete: vi.fn(), motionContext: context, metrics: { ...metrics }, ...patch,
  });
  mounted.push(harness);
  harness.render();
  return harness;
}
async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); }
async function feedback() {
  await vi.advanceTimersByTimeAsync(100);
  await vi.advanceTimersByTimeAsync(1500);
}
function utterance(index = 0): FakeUtterance { return synthesis.speak.mock.calls[index][0]; }
function lastFeedback(harness: HookHarness) {
  return harness.stateWrites.filter(Array.isArray).at(-1) as { message: string; detail: string; speech?: string; phaseName?: string }[];
}

beforeEach(() => {
  vi.useFakeTimers();
  runtime.location = "/analysis/sports/football/throw";
  synthesis.speaking = false;
  synthesis.pending = false;
  synthesis.getVoices.mockClear();
  synthesis.speak.mockReset().mockImplementation(() => { synthesis.speaking = true; });
  synthesis.cancel.mockReset().mockImplementation(() => { synthesis.speaking = false; synthesis.pending = false; });
  vi.stubGlobal("React", React);
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  vi.stubGlobal("window", { location: { pathname: runtime.location }, speechSynthesis: synthesis });
});
afterEach(async () => {
  mounted.splice(0).forEach(harness => harness.unmount());
  await flush();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("actual LiveCoachingOverlay cancellation", () => {
  it("preserves the 100/1500/4000ms phases, cue evaluation, and one completion", async () => {
    const harness = mount();
    await vi.advanceTimersByTimeAsync(99);
    expect(harness.stateWrites).not.toContain("analyzing");
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.stateWrites.at(-1)).toBe("analyzing");
    await vi.advanceTimersByTimeAsync(1499);
    expect(synthesis.speak).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.stateWrites.at(-1)).toBe("feedback");
    const expected = evaluateAllMetrics(getCoachingProfile("sports", "football", "Throw"), metrics, 3);
    expect(lastFeedback(harness).map(item => item.message)).toEqual(expected.map(item => item.message));
    expect(synthesis.speak).toHaveBeenCalledOnce();
    expect(utterance().text).toBe(`Rep 1. ${expected.slice(0, 2).map(item => item.speech || item.message).join(". ")}.`);
    await vi.advanceTimersByTimeAsync(3999);
    expect(harness.props.onComplete).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.stateWrites.at(-1)).toBe("ready");
    expect(harness.props.onComplete).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    expect(harness.props.onComplete).toHaveBeenCalledOnce();
  });

  it.each([0, 99, 100, 1599, 1600, 5599])("inactive cancels before/after await at elapsed %ims", async elapsed => {
    const harness = mount();
    await vi.advanceTimersByTimeAsync(elapsed);
    harness.update({ isActive: false });
    const writes = harness.stateWrites.length;
    const spoken = synthesis.speak.mock.calls.length;
    expect(vi.getTimerCount()).toBe(0);
    await vi.runAllTimersAsync();
    expect(harness.stateWrites).toHaveLength(writes);
    expect(synthesis.speak).toHaveBeenCalledTimes(spoken);
    expect(harness.props.onComplete).not.toHaveBeenCalled();
    expect(harness.tree).toBeNull();
    expect(synthesis.cancel).toHaveBeenCalledTimes(spoken ? 1 : 0);
  });

  it.each([0, 99, 100, 1599, 1600, 5599])("unmount cancels before/after await at elapsed %ims", async elapsed => {
    const harness = mount();
    await vi.advanceTimersByTimeAsync(elapsed);
    harness.unmount();
    const writes = harness.stateWrites.length;
    const spoken = synthesis.speak.mock.calls.length;
    expect(vi.getTimerCount()).toBe(0);
    await vi.runAllTimersAsync();
    expect(harness.stateWrites).toHaveLength(writes);
    expect(synthesis.speak).toHaveBeenCalledTimes(spoken);
    expect(harness.props.onComplete).not.toHaveBeenCalled();
  });

  it.each([100, 1500, 4000])("ignores cancellation after %ims timer resolves but before await resumes", async delay => {
    const harness = mount();
    if (delay >= 1500) await vi.advanceTimersByTimeAsync(100);
    if (delay === 4000) await vi.advanceTimersByTimeAsync(1500);
    // Synchronous timer advance resolves the Promise but leaves its continuation
    // queued. Cancellation must block even this already-resolved await.
    vi.advanceTimersByTime(delay);
    harness.unmount();
    const writes = harness.stateWrites.length;
    const spoken = synthesis.speak.mock.calls.length;
    await flush();
    await vi.runAllTimersAsync();
    expect(harness.stateWrites).toHaveLength(writes);
    expect(synthesis.speak).toHaveBeenCalledTimes(spoken);
    expect(harness.props.onComplete).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([100, 1500, 4000])("canonical capture stop guards %ims await before any React cleanup", async delay => {
    let capturing = true;
    const harness = mount({ isCurrent: () => capturing });
    if (delay >= 1500) await vi.advanceTimersByTimeAsync(100);
    if (delay === 4000) await vi.advanceTimersByTimeAsync(1500);
    vi.advanceTimersByTime(delay);
    capturing = false; // Parent's canonical stop happens synchronously.
    const writes = harness.stateWrites.length;
    const spoken = synthesis.speak.mock.calls.length;
    await flush();
    expect(harness.stateWrites).toHaveLength(writes);
    expect(synthesis.speak).toHaveBeenCalledTimes(spoken);
    expect(harness.props.onComplete).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    harness.unmount();
  });

  it.each([100, 1500, 4000])("new trigger after %ims timer resolves replaces the old continuation", async delay => {
    const oldComplete = vi.fn(), currentComplete = vi.fn();
    const harness = mount({ onComplete: oldComplete });
    if (delay >= 1500) await vi.advanceTimersByTimeAsync(100);
    if (delay === 4000) await vi.advanceTimersByTimeAsync(1500);
    const priorSpeech = synthesis.speak.mock.calls.length;
    vi.advanceTimersByTime(delay);
    harness.update({ triggerFeedback: true, currentRep: 2, totalReps: 2, onComplete: currentComplete });
    await flush();
    expect(synthesis.speak).toHaveBeenCalledTimes(priorSpeech);
    expect(oldComplete).not.toHaveBeenCalled();
    expect(currentComplete).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    await feedback();
    expect(synthesis.speak).toHaveBeenCalledTimes(priorSpeech + 1);
    expect(utterance(priorSpeech).text).toMatch(/^Rep 2\./);
    await vi.advanceTimersByTimeAsync(4000);
    expect(oldComplete).not.toHaveBeenCalled();
    expect(currentComplete).toHaveBeenCalledOnce();
  });

  it("does not start timers or speech for an already-invalid canonical capture", async () => {
    const harness = mount({ isCurrent: () => false });
    expect(vi.getTimerCount()).toBe(0);
    expect(harness.stateWrites).toHaveLength(0);
    await vi.runAllTimersAsync();
    expect(synthesis.speak).not.toHaveBeenCalled();
    expect(harness.props.onComplete).not.toHaveBeenCalled();
  });

  it.each(["inactive", "owner", "trigger", "context", "page"] as const)("live %s invalidation blocks resolved awaits before passive effects", async change => {
    const harness = mount();
    await vi.advanceTimersByTimeAsync(100);
    vi.advanceTimersByTime(1500);
    if (change === "page") {
      runtime.location = "/analysis/sports/golf/swing";
      window.location.pathname = runtime.location;
    }
    harness.update(change === "inactive" ? { isActive: false }
      : change === "owner" ? { ownerId: 2 }
      : change === "trigger" ? { triggerFeedback: true }
      : change === "context" ? { motionContext: { ...context, motionName: "Fastball" } } : {}, true);
    const writes = harness.stateWrites.length;
    await flush();
    expect(harness.stateWrites).toHaveLength(writes);
    expect(synthesis.speak).not.toHaveBeenCalled();
    expect(harness.props.onComplete).not.toHaveBeenCalled();
    harness.unmount();
  });

  it.each(["page", "context"] as const)("%s change cancels timers/speech without replaying the old rep", async change => {
    const harness = mount();
    await feedback();
    if (change === "page") {
      runtime.location = "/analysis/sports/golf/swing";
      window.location.pathname = runtime.location;
    }
    harness.update(change === "context" ? { motionContext: { ...context, motionName: "Fastball" } } : {});
    expect(vi.getTimerCount()).toBe(0);
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    const writes = harness.stateWrites.length;
    await vi.runAllTimersAsync();
    expect(harness.stateWrites).toHaveLength(writes);
    expect(synthesis.speak).toHaveBeenCalledOnce();
    expect(harness.props.onComplete).not.toHaveBeenCalled();
    harness.update({ triggerFeedback: true });
    await feedback();
    expect(synthesis.speak).toHaveBeenCalledTimes(2);
  });

  it("cancels old capture on ownerId change and lets only the new session complete", async () => {
    const oldComplete = vi.fn(), newComplete = vi.fn();
    const harness = mount({ onComplete: oldComplete });
    await feedback();
    const oldSpeechEnd = utterance().onend!;
    const oldSpeechError = utterance().onerror!;
    harness.update({ ownerId: 2, currentRep: 2, totalReps: 2, onComplete: newComplete });
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    await feedback();
    expect(synthesis.speak).toHaveBeenCalledTimes(2);
    expect(utterance(1).text).toMatch(/^Rep 2\./);
    oldSpeechEnd();
    oldSpeechError();
    await vi.advanceTimersByTimeAsync(4000);
    expect(oldComplete).not.toHaveBeenCalled();
    expect(newComplete).toHaveBeenCalledOnce();
    harness.unmount();
    // Late old callbacks did not clear current utterance ownership.
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
  });

  it("old unmounted session callbacks cannot affect a fresh remount", async () => {
    const old = mount();
    await feedback();
    const end = utterance().onend!, error = utterance().onerror!;
    old.unmount();
    const fresh = mount({ ownerId: 2 });
    await feedback();
    end();
    error();
    expect(old.props.onComplete).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(fresh.props.onComplete).toHaveBeenCalledOnce();
    fresh.unmount();
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
  });

  it("repeated triggers own exactly one timer/cycle, with only final rep speech/completion", async () => {
    const harness = mount();
    for (let rep = 2; rep <= 8; rep++) {
      await vi.advanceTimersByTimeAsync(50);
      harness.update({ triggerFeedback: !harness.props.triggerFeedback, currentRep: rep, totalReps: 8 });
      expect(vi.getTimerCount()).toBe(1);
    }
    await feedback();
    expect(synthesis.speak).toHaveBeenCalledOnce();
    expect(utterance().text).toMatch(/^Rep 8\./);
    await vi.advanceTimersByTimeAsync(4000);
    expect(harness.props.onComplete).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("new trigger during spoken feedback cancels owned speech, not merely its timer", async () => {
    const harness = mount({ currentRep: 1, totalReps: 2 });
    await feedback();
    const oldEnd = utterance().onend!, oldError = utterance().onerror!;
    harness.update({ triggerFeedback: true, currentRep: 2 });
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    expect(utterance().onend).toBeNull();
    expect(utterance().onerror).toBeNull();
    await feedback();
    oldEnd();
    oldError();
    harness.update({ audioEnabled: false });
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(harness.props.onComplete).toHaveBeenCalledOnce();
  });

  it("snapshots latest rep metrics at trigger; metric/frames/context object renders do not restart", async () => {
    const sourceMetrics = { ...metrics };
    const harness = mount({ metrics: sourceMetrics, currentRep: 1, totalReps: 2 });
    await vi.advanceTimersByTimeAsync(100);
    sourceMetrics.hipRotation = 100; // Mutating the parent's object cannot alter completed-rep feedback.
    harness.update({ metrics: { ...metrics, hipRotation: 100 }, motionContext: { ...context }, repFrames: [] });
    const writes = harness.stateWrites.length;
    await vi.advanceTimersByTimeAsync(1499);
    expect(harness.stateWrites).toHaveLength(writes);
    await vi.advanceTimersByTimeAsync(1);
    const originalExpected = evaluateAllMetrics(getCoachingProfile("sports", "football", "Throw"), metrics, 3);
    expect(lastFeedback(harness).map(item => item.message)).toEqual(originalExpected.map(item => item.message));
    expect(synthesis.speak).toHaveBeenCalledOnce();
    const latestMetrics = { ...metrics, hipRotation: 100 };
    harness.update({ triggerFeedback: true, currentRep: 2, metrics: latestMetrics });
    await feedback();
    const latestExpected = evaluateAllMetrics(getCoachingProfile("sports", "football", "Throw"), latestMetrics, 3);
    expect(lastFeedback(harness).map(item => item.message)).toEqual(latestExpected.map(item => item.message));
    expect(utterance(1).text).toMatch(/^Rep 2\./);
    expect(synthesis.speak).toHaveBeenCalledTimes(2);
  });

  it("preserves phase-aware evaluation and copies per-frame metrics at the trigger", async () => {
    const frames: FrameMetrics[] = Array.from({ length: 30 }, (_, i) => ({
      hipRotation: i * 3, shoulderRotation: i * 2, rightElbowAngle: 60 + i * 3,
      leftElbowAngle: 90, rightKneeFlexion: 160, leftKneeFlexion: 165, spineAngle: 8,
      rightShoulderAngle: 60, leftShoulderAngle: 60, footPositioning: 30, weightTransfer: i * 2,
    }));
    const expected = evaluateRepPhases("sports", "football", "Throw", frames.map(frame => ({ ...frame })), 3);
    const harness = mount({ repFrames: frames });
    frames.forEach(frame => { frame.hipRotation = 180; frame.rightElbowAngle = 180; });
    harness.update({ repFrames: frames.map(frame => ({ ...frame })) });
    await feedback();
    expect(lastFeedback(harness).map(item => ({ message: item.message, phaseName: item.phaseName })))
      .toEqual(expected.map(item => ({ message: item.message, phaseName: item.phaseName })));
    expect(synthesis.speak).toHaveBeenCalledOnce();
  });

  it("uses the latest completion callback without restarting the cycle", async () => {
    const old = vi.fn(), latest = vi.fn();
    const harness = mount({ onComplete: old });
    await feedback();
    harness.update({ onComplete: latest });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(old).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
  });
});

describe("owned optional Web Speech", () => {
  it.each(["end", "error"] as const)("clears utterance ownership on %s; stop does not globally cancel unrelated speech", async event => {
    const harness = mount();
    await feedback();
    const speech = utterance();
    const late = event === "end" ? speech.onend! : speech.onerror!;
    late();
    late();
    expect(speech.onend).toBeNull();
    expect(speech.onerror).toBeNull();
    synthesis.speaking = true; // A different producer is now talking.
    synthesis.pending = true;
    harness.unmount();
    expect(synthesis.cancel).not.toHaveBeenCalled();
    expect(harness.props.onComplete).not.toHaveBeenCalled();
  });

  it.each(["end", "error"] as const)("%s after canonical stop releases only old ownership before passive cleanup", async event => {
    let capturing = true;
    const harness = mount({ isCurrent: () => capturing });
    await feedback();
    const old = utterance();
    capturing = false;
    (event === "end" ? old.onend : old.onerror)!();
    synthesis.speaking = true; // Another producer starts before React cleanup.
    synthesis.pending = true;
    harness.unmount();
    expect(old.onend).toBeNull();
    expect(old.onerror).toBeNull();
    expect(synthesis.cancel).not.toHaveBeenCalled();
    expect(harness.props.onComplete).not.toHaveBeenCalled();
  });

  it("does not cancel unrelated speech when stopped before creating an utterance", async () => {
    const harness = mount();
    synthesis.speaking = true;
    synthesis.pending = true;
    harness.update({ isActive: false });
    await vi.runAllTimersAsync();
    expect(synthesis.cancel).not.toHaveBeenCalled();
    expect(synthesis.speak).not.toHaveBeenCalled();
  });

  it("cancels its queued utterance even if global speaking is still false", async () => {
    synthesis.speak.mockImplementation(() => { synthesis.pending = true; });
    const harness = mount();
    await feedback();
    expect(synthesis.speaking).toBe(false);
    expect(synthesis.pending).toBe(true);
    harness.unmount();
    expect(synthesis.cancel).toHaveBeenCalledOnce();
  });

  it.each(["disabled", "zero volume"] as const)("%s prevents speech at the current cycle's speech boundary", async toggle => {
    const harness = mount();
    await vi.advanceTimersByTimeAsync(100);
    vi.advanceTimersByTime(1500);
    harness.update(toggle === "disabled" ? { audioEnabled: false } : { volume: 0 }, true);
    await flush();
    expect(harness.stateWrites.at(-1)).toBe("feedback");
    expect(synthesis.speak).not.toHaveBeenCalled();
    harness.flushEffects();
    await vi.advanceTimersByTimeAsync(4000);
    expect(harness.props.onComplete).toHaveBeenCalledOnce();
  });

  it("muting stops owned audio without resetting analysis; unmuting does not repeat speech", async () => {
    const harness = mount();
    await feedback();
    const writes = harness.stateWrites.length;
    harness.update({ audioEnabled: false });
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    harness.update({ audioEnabled: true });
    expect(harness.stateWrites).toHaveLength(writes);
    expect(synthesis.speak).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(harness.props.onComplete).toHaveBeenCalledOnce();
  });

  it("uses current voice/volume preferences without restarting the data snapshot", async () => {
    const harness = mount();
    await vi.advanceTimersByTimeAsync(100);
    harness.update({ selectedVoice: "Alternate", volume: 0.4 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(synthesis.speak).toHaveBeenCalledOnce();
    expect(utterance().voice).toMatchObject({ name: "Alternate" });
    expect(utterance().volume).toBe(0.4);
  });

  it.each(["synthesis", "constructor", "speak throws", "voices throw"] as const)("%s unavailable/failed leaves visual coaching and completion working", async failure => {
    if (failure === "synthesis") delete (window as any).speechSynthesis;
    if (failure === "constructor") vi.stubGlobal("SpeechSynthesisUtterance", undefined);
    if (failure === "speak throws") synthesis.speak.mockImplementation(() => { throw new Error("audio blocked"); });
    if (failure === "voices throw") synthesis.getVoices.mockImplementationOnce(() => { throw new Error("voices unavailable"); });
    const harness = mount();
    await feedback();
    expect(harness.stateWrites.at(-1)).toBe("feedback");
    await vi.advanceTimersByTimeAsync(4000);
    expect(harness.props.onComplete).toHaveBeenCalledOnce();
    harness.unmount();
    expect(synthesis.cancel).not.toHaveBeenCalled();
  });

  it("settles and clears every owned timer on idempotent cancel", async () => {
    const cycle = createCoachingCycle(() => true);
    const first = cycle.wait(100), second = cycle.wait(1500), third = cycle.wait(4000);
    expect(vi.getTimerCount()).toBe(3);
    cycle.cancel();
    cycle.cancel();
    expect(await Promise.all([first, second, third])).toEqual([false, false, false]);
    expect(await cycle.wait(100)).toBe(false);
    cycle.speak("stale", { selectedVoice: "Google US English", volume: 1 });
    expect(synthesis.speak).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
