export interface Song {
  id: string;
  title: string;
  artist: string;
  key: string;
  /** Fret the capo sits on. 0 means no capo. Chord symbols stay the shapes you fret. */
  capo: number;
  body: string;
  createdAt: number;
  updatedAt: number;
  lastPlayedAt: number | null;
}

export interface Setlist {
  id: string;
  name: string;
  songIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface BackupFile {
  app: 'chordify';
  version: 1;
  exportedAt: string;
  songs: Song[];
  setlists: Setlist[];
}

export interface ImportCounts {
  songsAdded: number;
  songsUpdated: number;
  setlistsAdded: number;
  setlistsUpdated: number;
}
