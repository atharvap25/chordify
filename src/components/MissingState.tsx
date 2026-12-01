import { Link } from 'react-router-dom';
import { buttonClass } from './ui';

export function MissingState({ title, body }: { title: string; body: string }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 px-6">
      <h1 className="font-display text-2xl font-semibold">{title}</h1>
      <p className="leading-6 text-muted">{body}</p>
      <Link to="/" className={buttonClass('primary')}>
        Back to library
      </Link>
    </div>
  );
}
