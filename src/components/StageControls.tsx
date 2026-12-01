import { Sun } from 'lucide-react';
import { useWakeLock } from '../hooks/useWakeLock';
import { Button, cn } from './ui';

export function StageControls({
  fontSize,
  onChangeFont,
}: {
  fontSize: number;
  onChangeFont: (next: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-1" role="group" aria-label="Lyric size">
        <Button aria-label="Smaller lyrics" onClick={() => onChangeFont(Math.max(18, fontSize - 2))}>
          A−
        </Button>
        <span className="w-10 text-center font-mono text-sm text-muted">{fontSize}</span>
        <Button aria-label="Larger lyrics" onClick={() => onChangeFont(Math.min(52, fontSize + 2))}>
          A+
        </Button>
      </div>
      <WakeLockButton />
    </div>
  );
}

function WakeLockButton() {
  const { active, supported, error, toggle } = useWakeLock();
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        aria-pressed={active}
        aria-label="Toggle screen wake lock"
        disabled={!supported}
        onClick={toggle}
        className={cn(active && 'border-mark text-mark')}
      >
        <Sun className={cn('size-4', active && 'text-mark')} />
        {active ? 'Awake' : 'Wake lock'}
      </Button>
      {error ? <p className="max-w-48 text-right text-xs text-muted">{error}</p> : null}
      {!supported ? <p className="max-w-48 text-right text-xs text-muted">Wake lock unavailable</p> : null}
    </div>
  );
}
