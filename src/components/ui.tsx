import { useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type ButtonVariant = 'primary' | 'ghost' | 'danger';
type ButtonSize = 'md' | 'sm' | 'icon';

export function buttonClass(variant: ButtonVariant = 'ghost', size: ButtonSize = 'md'): string {
  return cn(
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-xl font-semibold touch-manipulation transition-colors duration-200 disabled:pointer-events-none disabled:opacity-40',
    size === 'md' && 'h-11 px-4 text-sm',
    size === 'sm' && 'h-11 px-3 text-sm',
    size === 'icon' && 'size-11',
    variant === 'primary' && 'bg-mark text-ink hover:bg-mark/90',
    variant === 'ghost' && 'border border-line bg-surface text-lyric hover:bg-surface-2',
    variant === 'danger' && 'border border-line bg-surface text-danger hover:bg-surface-2',
  );
}

export function StepControl({
  label,
  value,
  onDecrease,
  onIncrease,
  decreaseLabel,
  increaseLabel,
  decreaseDisabled,
  increaseDisabled,
  onValueClick,
  valueLabel,
}: {
  label: string;
  value: string;
  onDecrease: () => void;
  onIncrease: () => void;
  decreaseLabel: string;
  increaseLabel: string;
  decreaseDisabled?: boolean;
  increaseDisabled?: boolean;
  onValueClick?: () => void;
  valueLabel?: string;
}) {
  return (
    <div className="flex items-center" role="group" aria-label={label}>
      <Button
        size="icon"
        className="rounded-r-none"
        aria-label={decreaseLabel}
        disabled={decreaseDisabled}
        onClick={onDecrease}
      >
        −
      </Button>
      <button
        type="button"
        className="h-11 min-w-16 border-y border-line bg-surface px-2 text-center transition-colors duration-200 disabled:opacity-100"
        onClick={onValueClick}
        disabled={!onValueClick}
        aria-label={valueLabel ?? `${label} ${value}`}
      >
        <span className="block text-[10px] leading-none tracking-wide text-muted uppercase">{label}</span>
        <span className="mt-0.5 block font-mono text-sm leading-none text-mark">{value}</span>
      </button>
      <Button
        size="icon"
        className="rounded-l-none"
        aria-label={increaseLabel}
        disabled={increaseDisabled}
        onClick={onIncrease}
      >
        +
      </Button>
    </div>
  );
}

export function Button({
  variant = 'ghost',
  size = 'md',
  className,
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  return <button type={type} className={cn(buttonClass(variant, size), className)} {...props} />;
}

export const fieldClass =
  'h-12 w-full rounded-xl border border-line bg-stage px-3 text-base text-lyric transition-colors duration-200 placeholder:text-faint';

export function TextField({
  label,
  className,
  ...props
}: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  const generatedId = useId();
  const id = props.id ?? generatedId;
  return (
    <label className="block" htmlFor={id}>
      <span className="mb-2 block text-sm text-muted">{label}</span>
      <input id={id} className={cn(fieldClass, className)} {...props} />
    </label>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-scrim p-4 sm:items-center"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="max-h-[85dvh] w-full max-w-lg overflow-auto rounded-2xl border border-line bg-surface p-4 outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="font-display text-lg font-semibold">{title}</h2>
          <Button size="icon" aria-label="Close" onClick={onClose}>
            <X className="size-4" />
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  danger = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal open={open} title={title} onClose={onClose}>
      <p className="text-sm leading-6 text-muted">{body}</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
