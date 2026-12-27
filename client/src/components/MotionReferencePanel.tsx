import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import ProductionHologram from './ProductionHologram';
import { detectMotionType } from './Hologram3D';
import { resolveProductionMocap } from '@/lib/productionMocap';

export default function MotionReferencePanel({ motionName }: { motionName: string }) {
  const pathname = window.location.pathname;
  const clip = resolveProductionMocap(motionName, pathname);
  const protectedThrow = pathname === '/analysis/sports/football/throw';
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [rotation, setRotation] = useState(0);
  const duration = clip ? clip.trimEnd - clip.trimStart : 2.5;
  useEffect(() => {
    if (!playing || !ready) return;
    let frame = 0, previous = performance.now();
    const tick = (now: number) => {
      const step = (now - previous) / 1000 / duration;
      previous = now;
      setProgress(value => (value + step) % 1);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, ready, duration]);
  if (!clip && !protectedThrow) return null;
  return <section className="mb-6 rounded-lg bg-[#1a1f2e] p-4" aria-label="Movement reference">
    <div className="flex flex-wrap justify-between gap-2 mb-3">
      <h2 className="text-xl font-semibold">Movement Reference · {clip ? 'RAW mocap' : 'Original football hologram'}</h2>
      <Link className="text-cyan-400 underline" href={pathname.replace('/analysis/', '/replay/')}>Open Reference Replay</Link>
    </div>
    <p className="text-sm text-gray-400 mb-3">Reference only — not your recording or score.{clip && ' Licensed captured motion; no metric correction. Captured right-handed / right-footed sequence.'}</p>
    <div className="relative max-w-xl mx-auto rounded-lg overflow-hidden" style={{ aspectRatio: '4/3' }}>
      <ProductionHologram motionName={motionName} landmarks={[]} motionType={detectMotionType(motionName)}
        playbackProgress={progress} repDuration={duration} isPlaying={playing} rotationAngle={rotation}
        onRotationChange={setRotation} onLoadComplete={() => setReady(true)} />
    </div>
    <div className="flex items-center gap-3 mt-3">
      <button className="rounded bg-blue-600 px-4 py-2 disabled:opacity-50" disabled={!ready} onClick={() => setPlaying(value => !value)}>{playing ? 'Pause Reference' : 'Play Reference'}</button>
      <input aria-label="Reference timeline" className="flex-1" type="range" min="0" max="1" step="0.001" value={progress}
        onChange={event => { setPlaying(false); setProgress(Number(event.target.value)); }} />
      <span className="text-sm font-mono">{Math.round(progress * 100)}%</span>
    </div>
    <label className="flex items-center gap-3 mt-3 text-sm">View Angle
      <input aria-label="Reference view angle" className="flex-1" type="range" min="-180" max="180" value={rotation} onChange={event => setRotation(Number(event.target.value))} />{Math.round(rotation)}°
    </label>
  </section>;
}
