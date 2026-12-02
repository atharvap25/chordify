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
    <div className="flex items-center gap-1">
      <div className="flex items-center" role="group" aria-label="Lyric size">
        <Button size="icon" className="size-10 rounded-r-none" aria-label="Smaller lyrics" onClick={() => onChangeFont(Math.max(18, fontSize - 2))}>
          <span className="text-xs">A−</span>
        </Button>
        <Button size="icon" className="size-10 rounded-l-none border-l-0" aria-label="Larger lyrics" onClick={() => onChangeFont(Math.min(52, fontSize + 2))}>
          <span className="text-sm">A+</span>
        </Button>
      </div>
      <WakeLockButton />
    </div>
  );
}

function WakeLockButton() {
  const { active, supported, error, toggle } = useWakeLock();
  return (
    <Button
      size="icon"
      className={cn('size-10', active && 'border-mark text-mark')}
      aria-pressed={active}
      aria-label={error || (active ? 'Screen stays awake' : 'Keep the screen awake')}
      title={error || undefined}
      disabled={!supported}
      onClick={toggle}
    >
      <Sun className={cn('size-4', active && 'text-mark')} />
    </Button>
  );
}
