import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCaptureFinalizer, createRecorderUrlOwner, hasValidPoseFrames, TRACKING_FAILED_MESSAGE } from '../client/src/lib/captureSafety';
import Replay from '../client/src/pages/Replay';

const storage = vi.hoisted(() => ({ use: vi.fn() }));
vi.mock('../client/src/hooks/useCloudStorage', () => ({ useCloudStorage: storage.use }));

beforeAll(() => vi.stubGlobal('React', React));
afterAll(() => vi.unstubAllGlobals());
const validFrame = () => ({
  timestamp: 0,
  landmarks: Array.from({ length: 33 }, () => ({ x: 0.3, y: 0.5, z: 0, visibility: 0.9 })),
  metrics: {},
});

describe('minimum valid pose gate (F03)', () => {
  it.each([undefined, null, [], [{}], [{ landmarks: [] }], [{ landmarks: Array(33).fill(null) }]])('rejects missing or invalid frames: %j', frames => {
    expect(hasValidPoseFrames(frames)).toBe(false);
  });
  it('rejects non-finite coordinates and all-low-visibility poses', () => {
    const nonFinite = validFrame();
    nonFinite.landmarks[0].x = NaN;
    expect(hasValidPoseFrames([nonFinite])).toBe(false);
    const invisible = validFrame();
    invisible.landmarks.forEach(point => { point.visibility = 0.1; });
    expect(hasValidPoseFrames([invisible])).toBe(false);
  });
  it('accepts a real-shaped finite tracked pose, including legitimate zero coordinates', () => {
    const frame = validFrame(); frame.landmarks[0].x = 0;
    expect(hasValidPoseFrames([{}, frame])).toBe(true);
  });
  it.each([[], [{ landmarks: [] }], [{ ...validFrame(), landmarks: validFrame().landmarks.map(point => ({ ...point, visibility: 0 })) }]])('renders retry rather than any Replay scoring, saving, or export for invalid athlete data', frames => {
    storage.use.mockClear();
    const html = renderToStaticMarkup(createElement(Replay, {
      recordedFrames: frames as any, professionalReference: null, motionName: 'Throw', onBack: vi.fn(),
      detailedAnalysis: { overallScore: 99 }, videoUrl: 'blob:must-not-export',
    }));
    expect(html).toContain(TRACKING_FAILED_MESSAGE);
    expect(html).toContain('Try Again');
    expect(html).not.toContain('Save Session');
    expect(html).not.toContain('Share Video');
    expect(html).not.toContain('99/100');
    expect(html).not.toContain('<video');
    expect(storage.use).not.toHaveBeenCalled();
  });
});

describe('capture finalization ownership (F20)', () => {
  it('ignores completion before a capture and permits exactly one result/point award per capture', () => {
    const owner = createCaptureFinalizer();
    const score = vi.fn(() => 80), award = vi.fn();
    const finish = (id: number) => { if (owner.claim(id)) award(score()); };
    finish(owner.currentId());
    expect(score).not.toHaveBeenCalled();
    const id = owner.begin();
    finish(id); finish(id); finish(id);
    expect(score).toHaveBeenCalledTimes(1);
    expect(award).toHaveBeenCalledTimes(1);
    expect(award).toHaveBeenCalledWith(80);
    const next = owner.begin();
    finish(id); finish(next); finish(next);
    expect(score).toHaveBeenCalledTimes(2);
    expect(award).toHaveBeenCalledTimes(2);
  });
  it('claims a failed capture once without scoring or awarding, then allows a valid retry', () => {
    const owner = createCaptureFinalizer(); const score = vi.fn(); const points = vi.fn();
    const finish = (id: number, frames: unknown) => {
      if (!owner.claim(id) || !hasValidPoseFrames(frames)) return;
      score(); points();
    };
    const failed = owner.begin(); finish(failed, []); finish(failed, [validFrame()]);
    expect(score).not.toHaveBeenCalled(); expect(points).not.toHaveBeenCalled();
    finish(owner.begin(), [validFrame()]);
    expect(score).toHaveBeenCalledTimes(1); expect(points).toHaveBeenCalledTimes(1);
  });
});

describe('recorder URL ownership (F27)', () => {
  it('revokes the previous URL on replacement and the last URL on unmount exactly once', () => {
    const api = { createObjectURL: vi.fn().mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second'), revokeObjectURL: vi.fn() };
    const owner = createRecorderUrlOwner(api);
    expect(owner.replace(new Blob(['one']))).toBe('blob:first');
    expect(api.revokeObjectURL).not.toHaveBeenCalled();
    expect(owner.replace(new Blob(['two']))).toBe('blob:second');
    expect(api.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(api.revokeObjectURL).toHaveBeenCalledWith('blob:first');
    owner.dispose(); owner.dispose();
    expect(api.revokeObjectURL.mock.calls).toEqual([['blob:first'], ['blob:second']]);
  });
  it('does not create URLs from late recorder completion after unmount', () => {
    const api = { createObjectURL: vi.fn(), revokeObjectURL: vi.fn() };
    const owner = createRecorderUrlOwner(api); owner.dispose();
    expect(owner.replace(new Blob(['late']))).toBeNull();
    expect(api.createObjectURL).not.toHaveBeenCalled();
  });
  it('clears before a new capture and supports React effect re-activation', () => {
    const api = { createObjectURL: vi.fn().mockReturnValueOnce('blob:a').mockReturnValueOnce('blob:b'), revokeObjectURL: vi.fn() };
    const owner = createRecorderUrlOwner(api); owner.replace(new Blob()); owner.clear(); owner.dispose(); owner.activate();
    expect(owner.replace(new Blob())).toBe('blob:b'); owner.dispose();
    expect(api.revokeObjectURL.mock.calls).toEqual([['blob:a'], ['blob:b']]);
  });
});
