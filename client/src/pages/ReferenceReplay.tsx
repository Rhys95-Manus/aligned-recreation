import { useMemo } from 'react';
import { useLocation, useParams } from 'wouter';
import Header from '@/components/Header';
import { categoriesData } from '@/lib/motionsData';
import { resolveProductionMocap } from '@/lib/productionMocap';
import Replay from './Replay';
import NotFound from './NotFound';

/** Inspect the real Replay player without inventing athlete landmarks or scores. */
export default function ReferenceReplay() {
  const { categoryId, subcategoryId, motionId } = useParams();
  const [, navigate] = useLocation();
  const motion = categoriesData.find(category => category.id === categoryId)?.subcategories
    .find(sport => sport.id === subcategoryId)?.motions.find(item => item.id === motionId);
  const clip = resolveProductionMocap(motion?.name ?? '', window.location.pathname);
  const duration = clip ? clip.trimEnd - clip.trimStart : 2.5;
  // Transport-only timestamps: the empty landmarks/zero metrics are NOT a recording.
  // Reference-only mode hides athlete metrics, saving, exporting, and summaries.
  const frames = useMemo(() => Array.from({ length: Math.max(2, Math.ceil(duration * 30)) }, (_, index) => ({
    timestamp: index * 1000 / 30,
    landmarks: [],
    metrics: { hipRotation: 0, shoulderRotation: 0, rightElbowAngle: 0, leftElbowAngle: 0,
      rightKneeFlexion: 0, leftKneeFlexion: 0, spineAngle: 0, rightShoulderAngle: 0,
      leftShoulderAngle: 0, footPositioning: 0, weightTransfer: 0 },
  })), [duration]);
  if (!motion) return <NotFound />;
  const back = `/analysis/${categoryId}/${subcategoryId}/${motionId}?motion=${encodeURIComponent(motion.name)}&category=${categoryId}&subcategory=${subcategoryId}`;
  return <><Header /><Replay key={`${categoryId}/${subcategoryId}/${motionId}`} recordedFrames={frames} professionalReference={null}
    motionName={motion.name} referenceOnly onBack={() => navigate(back)} /></>;
}
