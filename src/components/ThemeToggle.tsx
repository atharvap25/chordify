import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { Button } from './ui';

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const dark = theme === 'dark';
  return (
    <Button
      size="icon"
      aria-pressed={dark}
      aria-label={dark ? 'Switch to daylight mode' : 'Switch to stage mode'}
      title={dark ? 'Daylight mode' : 'Stage mode'}
      onClick={toggle}
    >
      {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </Button>
  );
}
