import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url));
// Captured from the verified user_github/main baseline 40b19e2, before Batch 1.
const protectedFiles = [
  ['client/src/data/professionalReferences.ts', '6eb74a1175a941f7724d94617c9701d7a82511a1ae400b0c439055b10486e60d'],
  ['client/src/data/metricWeights.ts', '52355708cd6f55c0c5fbc1fdc6f9bc17ce196d3ec2363c544be1a410b4db44bc'],
  ['client/src/components/Hologram3D.tsx', '00d65ef7eca3836368493383af79f5ddff4d1a8e72d16bd88e09fe4e83fd99a6'],
  ['client/src/components/ProductionHologram.tsx', '6d57304f9b9dcd60070f1abac838184fa39940ee912ab65cbfe18020e9d55d93'],
  ['client/src/data/footballKickAnimations.ts', 'fab41cd5a16aebf71273269fc5986373cc93e251a2f783b522d2a11d97ad24aa'],
  ['client/src/lib/productionMocap.ts', '90470b628957460b1caed4dda09371bbf9f52e450b047a8db8580214671cf5e6'],
  ['client/src/data/mocapClips.ts', '0e79a875b84487c8d8054e8545aa625e5ebcbda04de730699209d76091631f8a'],
  ['client/src/lib/mocapPipeline.ts', '1f9853a701b5782297d2005f7f731fad9bcffa0b2df4475012b1b698588d0540'],
] as const;
const scoringBlocks = [
  ['    // Get professional reference for this motion', '    // Use captured rep boundaries if available', '81fd214148b6940ccff3871a38d89b05b10bb885bce2e325a270acc3590c9a68'],
  ['    // Award points', '    // REMOVED SPEECH', '090b32c4d01c825b11ad43df22f830d362d8554b9d35fedc1a7754a283d204b8'],
] as const;

describe('capture Batch 1 protected baseline', () => {
  it.each(protectedFiles)('preserves %s byte-for-byte', (path, expected) => {
    expect(hash(source(path))).toBe(expected);
  });
  it.each(scoringBlocks)('preserves the scoring block beginning %s', (start, end, expected) => {
    const analysis = source('client/src/pages/Analysis.tsx').toString('utf8');
    const first = analysis.indexOf(start), last = analysis.indexOf(end, first);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(last).toBeGreaterThan(first);
    expect(hash(analysis.slice(first, last))).toBe(expected);
  });
});
