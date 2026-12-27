import { Button } from '@/components/ui/button';
import { TRACKING_FAILED_MESSAGE } from '@/lib/captureSafety';

export default function TrackingFailure({ onRetry }: { onRetry: () => void }) {
  return <section role="alert" className="rounded-lg border border-amber-500/50 bg-amber-950/30 p-6 text-white">
    <h2 className="text-xl font-semibold mb-2">Tracking failed</h2>
    <p className="mb-4 text-amber-100">{TRACKING_FAILED_MESSAGE}</p>
    <Button onClick={onRetry}>Try Again</Button>
  </section>;
}
