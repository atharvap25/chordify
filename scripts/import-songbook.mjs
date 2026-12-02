import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isChordSymbol } from '../src/lib/chords.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(join(root, 'songs.txt'), 'utf8');
const destination = join(root, 'songbook');
await mkdir(destination, { recursive: true });

const chunks = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split(/\n(?=Song\s*-)/);
const songs = chunks.map(parseSong).filter((song) => song.title);

for (const song of songs) {
  const file = join(destination, `${song.slug}.chopro`);
  await writeFile(file, song.chopro, 'utf8');
  console.log(`${song.slug}\tcapo ${song.capo}\t${song.lines} lines`);
}

function parseSong(chunk) {
  const rows = chunk.split('\n');
  let title = '';
  let artist = '';
  let key = '';
  let capo = 0;
  let start = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const header = /^(Song|By|Key|Capo)\s*-\s*(.*)$/i.exec(rows[index].trim());
    if (!header) {
      if (rows[index].trim() === '' && title) {
        start = index + 1;
        continue;
      }
      if (title) {
        start = index;
        break;
      }
      continue;
    }
    const name = header[1].toLowerCase();
    const value = header[2].trim();
    if (name === 'song') title = value;
    if (name === 'by') artist = value;
    if (name === 'key') key = value;
    if (name === 'capo') capo = readCapo(value);
    start = index + 1;
  }

  const body = renderBody(rows.slice(start));
  const slug = slugify(title);
  const header = [
    `{title: ${title}}`,
    `{artist: ${artist}}`,
    `{key: ${key || 'C'}}`,
    capo > 0 ? `{capo: ${capo}}` : '',
  ].filter(Boolean);
  return {
    title,
    slug,
    capo,
    lines: body.split('\n').length,
    chopro: `${header.join('\n')}\n\n${body.trim()}\n`,
  };
}

function renderBody(rows) {
  const lines = [];
  for (let index = 0; index < rows.length; index += 1) {
    const raw = rows[index].replace(/\s+$/, '');
    if (!raw.trim() || /^\s*\*+\s*$/.test(raw)) {
      if (lines.at(-1) !== '') lines.push('');
      continue;
    }
    const section = /^\s*\[([^\]]+)\]\s*$/.exec(raw);
    if (section && !isChordToken(section[1].trim())) {
      lines.push(`[${section[1].trim()}]`);
      continue;
    }
    const { music, note } = splitNote(raw);
    if (!music.trim() && note) {
      lines.push(`{comment: ${note.replace(/^\(|\)$/g, '')}}`);
      continue;
    }
    if (!isChordLine(music)) {
      lines.push(raw.trim());
      continue;
    }
    const next = rows[index + 1] ?? '';
    const nextIsLyric = isLyricLine(next);
    if (nextIsLyric) {
      lines.push(alignChords(music, next.replace(/\s+$/, '')));
      if (note) lines.push(`{comment: ${note.replace(/^\(|\)$/g, '')}}`);
      index += 1;
      continue;
    }
    lines.push(chordOnly(music));
    if (note) lines.push(`{comment: ${note.replace(/^\(|\)$/g, '')}}`);
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function alignChords(chordLine, lyricLine) {
  const marks = chordMarks(chordLine);
  let built = '';
  let cursor = 0;
  for (const mark of marks) {
    const column = Math.min(mark.index, lyricLine.length);
    if (column < cursor) {
      built += `[${mark.label}]`;
      continue;
    }
    built += lyricLine.slice(cursor, column);
    built += `[${mark.label}]`;
    cursor = column;
  }
  built += lyricLine.slice(cursor);
  const repeats = repeatMarks(chordLine);
  return `${built.trimEnd()}${repeats ? ` ${repeats}` : ''}`.trim();
}

function chordOnly(chordLine) {
  const chords = chordMarks(chordLine).map((mark) => `[${mark.label}]`);
  const repeats = repeatMarks(chordLine);
  return `${chords.join(' ')}${repeats ? ` ${repeats}` : ''}`.trim();
}

function chordMarks(line) {
  return scanTokens(line).flatMap((token) => {
    const kind = classify(token.text);
    if (kind.kind !== 'chord' && kind.kind !== 'nc') return [];
    return [{ index: token.index, label: kind.label }];
  });
}

function repeatMarks(line) {
  const repeats = scanTokens(line)
    .map((token) => (classify(token.text).kind === 'repeat' ? classify(token.text).label : ''))
    .filter(Boolean);
  return repeats.map((repeat) => `(${repeat})`).join(' ');
}

function isChordLine(line) {
  const tokens = scanTokens(line).map((token) => classify(token.text));
  if (tokens.length === 0) return false;
  let chords = 0;
  for (const token of tokens) {
    if (token.kind === 'word') return false;
    if (token.kind === 'chord' || token.kind === 'nc') chords += 1;
  }
  return chords > 0;
}

function isLyricLine(line) {
  if (!line.trim() || isStructural(line) || isNoteLine(line)) return false;
  return !isChordLine(splitNote(line).music);
}

function isNoteLine(line) {
  const { music, note } = splitNote(line);
  return Boolean(note) && !music.trim();
}

function scanTokens(line) {
  return [...line.matchAll(/\[[^\]]+\]|\([^)]*\)|\S+/g)].map((match) => ({
    index: match.index ?? 0,
    text: match[0],
  }));
}

function classify(token) {
  const bracket = /^\[([^\]]+)\]$/.exec(token);
  if (bracket) {
    const inner = bracket[1].trim();
    if (isChordToken(inner)) return { kind: 'chord', label: cleanChord(inner) };
    return { kind: 'word', label: token };
  }
  if (token === '|' || token === '||' || token === '|:' || token === ':|') return { kind: 'bar', label: token };
  if (/^\(.*\)$/.test(token)) return { kind: 'note', label: token };
  const bare = token.replace(/^[([{]+|[)\].,…]+$/g, '');
  if (/^x\d+$/i.test(bare)) return { kind: 'repeat', label: bare };
  if (/^n\.?c\.?$/i.test(bare)) return { kind: 'nc', label: 'N.C.' };
  if (isChordToken(bare)) return { kind: 'chord', label: cleanChord(bare) };
  return { kind: 'word', label: token };
}

function isStructural(line) {
  const section = /^\s*\[([^\]]+)\]\s*$/.exec(line);
  return Boolean(section && !isChordToken(section[1].trim()));
}

function isChordToken(token) {
  return isChordSymbol(token.replace(/^[([{]+|[)\].,…]+$/g, ''));
}

function cleanChord(token) {
  return token.replace(/^[([{]+|[)\].,…]+$/g, '');
}

function splitNote(line) {
  const whole = /^\s*(\([^)]*\))\s*$/.exec(line);
  if (whole) return { music: '', note: whole[1] };
  const tail = /^(.*\S)\s+(\([^)]*\))\s*$/.exec(line);
  if (!tail || !isChordLine(tail[1])) return { music: line, note: '' };
  return { music: tail[1], note: tail[2] };
}

function readCapo(value) {
  const match = /(\d+)/.exec(value);
  if (!match) return 0;
  return Math.max(0, Math.min(11, Number(match[1])));
}

function slugify(title) {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'song';
}
