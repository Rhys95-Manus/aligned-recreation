import { getMocapClip, type MocapClipConfig } from '@/data/mocapClips';

/** Explicit production allowlist. Never infer a sport from "swing", "shot", or "serve". */
export const productionMocapMappings = [
  { subcategory: 'baseball', motionId: 'fastball', name: 'Fastball', clipId: 'baseball-fastball', aliases: ['baseball pitch', 'baseball fastball'], scopedAliases: ['pitch'] },
  { subcategory: 'baseball', motionId: 'batting-swing', name: 'Batting Swing', clipId: 'baseball-batting-swing', aliases: ['baseball batting swing'], scopedAliases: [] },
  { subcategory: 'golf', motionId: 'driver-swing', name: 'Driver Swing', clipId: 'golf-driver-swing', aliases: ['golf swing', 'golf driver swing'], scopedAliases: [] },
  { subcategory: 'soccer', motionId: 'passing', name: 'Passing', clipId: 'soccer-passing', aliases: ['soccer passing'], scopedAliases: [] },
  { subcategory: 'soccer', motionId: 'power-shot', name: 'Power Shot', clipId: 'soccer-power-shot', aliases: ['soccer power shot', 'soccer shot'], scopedAliases: ['shot'] },
  { subcategory: 'tennis', motionId: 'serve', name: 'Serve', clipId: 'tennis-serve', aliases: ['tennis serve'], scopedAliases: [] },
] as const;

export function resolveProductionMocap(motionName: string, pathname = '', category = '', subcategory = ''): MocapClipConfig | undefined {
  // The real route wins over potentially stale display/query names, including a
  // negative match: Curveball?motion=Fastball must never become the fastball clip.
  const route = pathname.toLowerCase().match(/^\/(?:analysis|replay)\/([^/]+)\/([^/]+)\/([^/]+)\/?$/);
  if (route) {
    const [, routeCategory, sport, id] = route;
    if (routeCategory !== 'sports') return undefined;
    const match = productionMocapMappings.find(item => item.subcategory === sport && item.motionId === id);
    return match ? getMocapClip(match.clipId) : undefined;
  }
  const name = motionName.trim().toLowerCase().replace(/\s+/g, ' ');
  if (category && category.toLowerCase() !== 'sports') return undefined;
  const sport = subcategory.toLowerCase();
  const match = productionMocapMappings.find(item => {
    if (sport && sport !== item.subcategory) return false;
    if (item.aliases.some(alias => alias === name)) return true;
    return sport === item.subcategory && (item.name.toLowerCase() === name || item.scopedAliases.some(alias => alias === name));
  });
  return match ? getMocapClip(match.clipId) : undefined;
}

/** Normalized Replay progress seeks the entire trimmed RAW clip, never a phase correction. */
export function rawMocapTime(progress: number, duration: number): number {
  if (!Number.isFinite(progress) || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.max(0, Math.min(1, progress)) * duration;
}
