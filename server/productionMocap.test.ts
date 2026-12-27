import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  productionMocapMappings,
  rawMocapTime,
  resolveProductionMocap,
} from '../client/src/lib/productionMocap';
import {
  detectMotionType,
  getModelUrlForMotion,
} from '../client/src/components/Hologram3D';
import { mocapClips } from '../client/src/data/mocapClips';

// Baseline userGitHubf60243ed: captured before the production mocap adapter work.
const HOLOGRAM3D_SHA256 = 'ec32da629e99dd7fdb8cab852d84b356b2f643700d3a0509680c89ee0dd00d6c';
const FOOTBALL_KICK_ANIMATIONS_SHA256 = 'fab41cd5a16aebf71273269fc5986373cc93e251a2f783b522d2a11d97ad24aa';

const footballModelUrl = getModelUrlForMotion('football_throw');
const basketballModelUrl = getModelUrlForMotion('basketball_jumpshot');

function sha256(relativePath: string): string {
  return createHash('sha256')
    .update(readFileSync(new URL(`../${relativePath}`, import.meta.url)))
    .digest('hex');
}

const expectedCatalogue = [
  ['baseball', 'fastball', 'Fastball', 'baseball-fastball'],
  ['baseball', 'batting-swing', 'Batting Swing', 'baseball-batting-swing'],
  ['golf', 'driver-swing', 'Driver Swing', 'golf-driver-swing'],
  ['soccer', 'passing', 'Passing', 'soccer-passing'],
  ['soccer', 'power-shot', 'Power Shot', 'soccer-power-shot'],
  ['tennis', 'serve', 'Serve', 'tennis-serve'],
] as const;

describe('production mocap contracts', () => {
  it('keeps the six-entry exact catalogue and resolves each clip config', () => {
    expect(productionMocapMappings).toHaveLength(6);
    expect(productionMocapMappings.map(({ subcategory, motionId, name, clipId }) => [subcategory, motionId, name, clipId])).toEqual(expectedCatalogue);

    for (const [sport, id, name, clipId] of expectedCatalogue) {
      const config = resolveProductionMocap(`${sport} ${name}`, '', 'sports', sport);
      expect(config?.id).toBe(clipId);
      expect(config).toBe(mocapClips.find((clip) => clip.id === clipId));
      expect(resolveProductionMocap('', `/analysis/sports/${sport}/${id}`)?.id).toBe(clipId);
      expect(resolveProductionMocap('', `/replay/sports/${sport}/${id}/`)?.id).toBe(clipId);
    }
  });

  it('accepts only the fully qualified aliases globally and the two scoped aliases in context', () => {
    const globalAliases: Record<string, string> = {
      'baseball pitch': 'baseball-fastball',
      'baseball fastball': 'baseball-fastball',
      'baseball batting swing': 'baseball-batting-swing',
      'golf swing': 'golf-driver-swing',
      'golf driver swing': 'golf-driver-swing',
      'soccer passing': 'soccer-passing',
      'soccer power shot': 'soccer-power-shot',
      'soccer shot': 'soccer-power-shot',
      'tennis serve': 'tennis-serve',
    };
    for (const [alias, clipId] of Object.entries(globalAliases)) {
      expect(resolveProductionMocap(alias)?.id).toBe(clipId);
      expect(resolveProductionMocap(alias, '', 'sports')?.id).toBe(clipId);
    }

    expect(resolveProductionMocap('pitch', '', 'sports', 'baseball')?.id).toBe('baseball-fastball');
    expect(resolveProductionMocap('shot', '', 'sports', 'soccer')?.id).toBe('soccer-power-shot');
    expect(resolveProductionMocap('Fastball', '', 'sports', 'baseball')?.id).toBe('baseball-fastball');
    expect(resolveProductionMocap('Driver Swing', '', 'sports', 'golf')?.id).toBe('golf-driver-swing');

    expect(resolveProductionMocap('pitch')).toBeUndefined();
    expect(resolveProductionMocap('shot')).toBeUndefined();
    expect(resolveProductionMocap('pitch', '', 'sports', 'soccer')).toBeUndefined();
    expect(resolveProductionMocap('shot', '', 'sports', 'baseball')).toBeUndefined();
    expect(resolveProductionMocap('Fastball', '', 'sports', 'golf')).toBeUndefined();
    expect(resolveProductionMocap('Driver Swing', '', 'sports', 'baseball')).toBeUndefined();
    expect(resolveProductionMocap('Fastball', '', 'fitness', 'baseball')).toBeUndefined();
  });

  it('uses authoritative sports routes and never lets a conflicting display name win', () => {
    expect(resolveProductionMocap('Fastball', '/analysis/sports/baseball/batting-swing')?.id).toBe('baseball-batting-swing');
    expect(resolveProductionMocap('Fastball', '/replay/sports/baseball/fastball')?.id).toBe('baseball-fastball');
    expect(resolveProductionMocap('Fastball', '/analysis/sports/soccer/unknown')).toBeUndefined();
    expect(resolveProductionMocap('Fastball', '/analysis/sports/baseball/curveball')).toBeUndefined();
    expect(resolveProductionMocap('Fastball', '/analysis/fitness/baseball/fastball')).toBeUndefined();
    expect(resolveProductionMocap('Fastball', '/analysis/sports/baseball/fastball/extra')).toBeUndefined();
    expect(resolveProductionMocap('Fastball', '/not-a-route/sports/baseball/fastball')).toBeUndefined();
  });

  it('rejects non-catalogue pitch types and sport lookalikes', () => {
    const negatives = [
      'curveball', 'slider', 'changeup', 'sinker', 'cutter', 'knuckleball',
      'golf iron', 'iron swing', 'putting', 'golf putting',
      'tennis forehand', 'tennis backhand', 'forehand', 'backhand',
      'football', 'football throw', 'basketball shot', 'shot put',
      'basketball pitch', 'basketball fastball', 'basketball batting swing',
      'basketball driver swing', 'basketball passing', 'basketball power shot',
      'basketball serve',
    ];
    for (const name of negatives) expect(resolveProductionMocap(name)).toBeUndefined();
  });

  it('preserves actual protected Hologram motion detection and model selection', () => {
    expect(detectMotionType('Football Throw')).toBe('football_throw');
    expect(detectMotionType('Punt')).toBe('football_punt');
    expect(detectMotionType('Football Field Goal')).toBe('football_fieldgoal');
    expect(detectMotionType('Basketball Jump Shot')).toBe('basketball_jumpshot');
    expect(detectMotionType('Basketball Dribble')).toBe('basketball_dribble');

    expect(getModelUrlForMotion('football_throw')).toBe(footballModelUrl);
    expect(getModelUrlForMotion('football_punt')).toBe(footballModelUrl);
    expect(getModelUrlForMotion('football_fieldgoal')).toBe(footballModelUrl);
    expect(getModelUrlForMotion('basketball_jumpshot')).toBe(basketballModelUrl);
    expect(getModelUrlForMotion('basketball_dribble')).toBe(footballModelUrl);
  });

  it('keeps protected Hologram and football animation source hashes unchanged', () => {
    expect(sha256('client/src/components/Hologram3D.tsx')).toBe(HOLOGRAM3D_SHA256);
    expect(sha256('client/src/data/footballKickAnimations.ts')).toBe(FOOTBALL_KICK_ANIMATIONS_SHA256);
  });

  it('clamps raw mocap time, including invalid progress and endpoint values', () => {
    expect(rawMocapTime(-1, 4)).toBe(0);
    expect(rawMocapTime(0, 4)).toBe(0);
    expect(rawMocapTime(0.25, 4)).toBe(1);
    expect(rawMocapTime(1, 4)).toBe(4);
    expect(rawMocapTime(2, 4)).toBe(4);
    expect(rawMocapTime(Number.NaN, 4)).toBe(0);
    expect(rawMocapTime(Number.POSITIVE_INFINITY, 4)).toBe(0);
    expect(rawMocapTime(0.5, 0)).toBe(0);
    expect(rawMocapTime(0.5, -1)).toBe(0);
    expect(rawMocapTime(0.5, Number.NaN)).toBe(0);
  });
});
