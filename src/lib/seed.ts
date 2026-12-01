import type { Song } from '../types';

const createdAt = Date.parse('2026-11-01T12:00:00');
const playedAt = Date.parse('2026-11-26T19:30:00');

export const SEED_SONGS: Song[] = [
  {
    id: '6f0a9b2e-1c44-4a1e-9d31-0a5c2e7b1001',
    title: 'Amazing Grace',
    artist: 'John Newton',
    key: 'G',
    createdAt,
    updatedAt: createdAt,
    lastPlayedAt: playedAt,
    body: `{comment: Verse 1}
[G]Amazing [G7]grace, how [C]sweet the [G]sound
That [Em]saved a [C]wretch like [D]me
I [G]once was [G7]lost, but [C]now am [G]found
Was [Em]blind, but [D]now I [G]see

{comment: Verse 2}
'Twas [G]grace that [G7]taught my [C]heart to [G]fear
And [Em]grace my [C]fears re[D]lieved
How [G]precious [G7]did that [C]grace ap[G]pear
The [Em]hour I [D]first be[G]lieved`,
  },
  {
    id: '6f0a9b2e-1c44-4a1e-9d31-0a5c2e7b1002',
    title: 'Aura Lea',
    artist: 'W. W. Fosdick',
    key: 'C',
    createdAt,
    updatedAt: createdAt,
    lastPlayedAt: null,
    body: `{comment: Verse}
[C]As the blackbird [G7]in the [C]spring
[C]'Neath the willow [G7]tree
[C]Sat and piped, I [F]heard him [C]sing
[G7]Singing Aura [C]Lea

{comment: Chorus}
[C]Aura [F]Lea, [C]Aura [G7]Lea
[C]Maid of golden [G7]hair
[C]Sunshine came a[F]long with [C]thee
And [G7]swallows in the [C]air`,
  },
];
