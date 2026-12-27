import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import ProductionHologram from './ProductionHologram';
import { detectMotionType } from './Hologram3D';
import { resolveProductionMocap } from '@/lib/productionMocap';

export default function MotionReferencePanel({ motionName }: { motionName: string }) {
  const pathname = window.location.pathname;
  // A changed motion gets fresh state without a parent effect overwriting a
  // synchronous child renderer/setup failure during passive-effect mounting.
  return <ReferencePanel key={`${pathname}:${motionName}`} motionName={motionName} pathname={pathname} />;
}

function ReferencePanel({ motionName, pathname }: { motionName: string; pathname: string }) {
  const clip = resolveProductionMocap(motionName, pathname);
  const protectedThrow = pathname === '/analysis/sports/football/throw';
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [rotation, setRotation] = useState(0);
  const referenceKey = `${pathname}:${motionName}:${attempt}`;
  const activeReference = useRef<string | null>(referenceKey);
  activeReference.current = referenceKey;
  const duration = clip ? clip.trimEnd - clip.trimStart : 2.5;
  useEffect(() => {
    activeReference.current = referenceKey;
    return () => {
      if (activeReference.current === referenceKey) activeReference.current = null;
    };
  }, [referenceKey]);
  useEffect(() => {
    if (!playing || !ready || failed) return;
    let frame = 0, previous = performance.now();
    const tick = (now: number) => {
      const step = (now - previous) / 1000 / duration;
      previous = now;
      setProgress(value => (value + step) % 1);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, ready, failed, duration]);
  if (!clip && !protectedThrow) return null;
  return <section className="mb-6 rounded-lg bg-[#1a1f2e] p-4" aria-label="Professional reference motion">
    <div className="flex flex-wrap justify-between gap-2 mb-3">
      <h2 className="text-xl font-semibold">Professional reference motion</h2>
      <Link className="text-cyan-400 underline" href={pathname.replace('/analysis/', '/replay/')}>Open Reference Replay</Link>
    </div>
    <p className="text-sm text-gray-400 mb-3">Reference only — not your recording or score.{clip && ' This example shows a right-handed or right-footed movement.'}</p>
    <div className="relative max-w-xl mx-auto rounded-lg overflow-hidden" style={{ aspectRatio: '4/3' }}>
      <ProductionHologram key={referenceKey} motionName={motionName} pathname={pathname} landmarks={[]} motionType={detectMotionType(motionName)}
        playbackProgress={progress} repDuration={duration} isPlaying={playing} rotationAngle={rotation}
        onRotationChange={setRotation} onLoadComplete={() => {
          if (activeReference.current !== referenceKey) return;
          setFailed(false);
          setReady(true);
        }} onLoadError={() => {
          if (activeReference.current !== referenceKey) return;
          setReady(false);
          setPlaying(false);
          setFailed(true);
        }} />
      {failed && <div role="alert" className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#0a0e27] p-4 text-center">
        <p className="text-sm text-gray-300">Professional reference motion could not be loaded. Please try again.</p>
        <button className="rounded bg-blue-600 px-4 py-2" onClick={() => {
          // Invalidate callbacks immediately, before React commits the fresh mount.
          activeReference.current = null;
          setReady(false);
          setFailed(false);
          setPlaying(false);
          setProgress(0);
          setAttempt(value => value + 1);
        }}>Retry</button>
      </div>}
    </div>
    <div className="flex items-center gap-3 mt-3">
      <button className="rounded bg-blue-600 px-4 py-2 disabled:opacity-50" disabled={!ready || failed} onClick={() => setPlaying(value => !value)}>{playing ? 'Pause Reference' : 'Play Reference'}</button>
      <input aria-label="Reference timeline" className="flex-1 disabled:opacity-50" type="range" min="0" max="1" step="0.001" value={progress} disabled={!ready || failed}
        onChange={event => { setPlaying(false); setProgress(Number(event.target.value)); }} />
      <span className="text-sm font-mono">{Math.round(progress * 100)}%</span>
    </div>
    <label className="flex items-center gap-3 mt-3 text-sm">View Angle
      <input aria-label="Reference view angle" className="flex-1 disabled:opacity-50" type="range" min="-180" max="180" value={rotation} disabled={!ready || failed} onChange={event => setRotation(Number(event.target.value))} />{Math.round(rotation)}°
    </label>
  </section>;
}
