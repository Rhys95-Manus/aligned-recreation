import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Hologram3D, { detectMotionType, getModelUrlForMotion } from '../client/src/components/Hologram3D';
import ProductionHologram from '../client/src/components/ProductionHologram';
import { productionMocapMappings } from '../client/src/lib/productionMocap';

// Vitest uses classic JSX here, unlike the app's automatic JSX runtime. Supply
// its runtime in this isolated test harness, never by editing protected code.
beforeAll(() => vi.stubGlobal('React', React));
afterAll(() => vi.unstubAllGlobals());

const football = 'https://d2xsxph8kpxj0f.cloudfront.net/310519663143408740/Gd6AiijCmPwLtcbfaErCFP/fotball2_b7f18e4a.glb';
const male = 'https://d2xsxph8kpxj0f.cloudfront.net/310519663143408740/Gd6AiijCmPwLtcbfaErCFP/MaleHologram_quant_d74b85d9.glb';

describe('actual production hologram adapter', () => {
  it.each([
    ['football', 'throw', 'Throw', 'football_throw', football],
    ['football', 'punt', 'Punt', 'football_punt', football],
    ['football', 'field-goal', 'Field Goal', 'football_fieldgoal', football],
    ['basketball', 'jump-shot', 'Jump Shot', 'basketball_jumpshot', male],
    ['basketball', 'free-throw', 'Free Throw', 'basketball_jumpshot', male],
    ['basketball', 'layup', 'Layup', 'basketball_jumpshot', male],
    ['basketball', 'dribbling', 'Dribbling', 'basketball_dribble', football],
  ] as const)('passes %s/%s to the unchanged legacy component', (sport, id, name, type, model) => {
    expect(detectMotionType(name)).toBe(type);
    expect(getModelUrlForMotion(type)).toBe(model);
    const legacy = { landmarks: [], motionType: type, playbackProgress: 0.62, repDuration: 2.5, rotationAngle: 90, isRightHanded: false, isPlaying: false };
    const original = renderToStaticMarkup(createElement(Hologram3D, legacy));
    for (const page of ['analysis', 'replay']) {
      const adapted = renderToStaticMarkup(createElement(ProductionHologram, {
        ...legacy, motionName: name, pathname: `/${page}/sports/${sport}/${id}`,
      }));
      expect(adapted).toBe(original);
      expect(adapted).not.toContain('data-production-mocap');
    }
  });

  it.each(productionMocapMappings)('selects RAW playback only for $subcategory/$motionId', item => {
    for (const page of ['analysis', 'replay']) {
      const markup = renderToStaticMarkup(createElement(ProductionHologram, {
        landmarks: [], motionName: item.name, pathname: `/${page}/sports/${item.subcategory}/${item.motionId}`,
      }));
      expect(markup).toContain(`data-production-mocap="${item.clipId}"`);
      expect(markup).toContain('Loading professional reference motion');
    }
  });
});
