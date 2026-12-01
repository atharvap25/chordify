export interface Song {
  id: string;
  title: string;
  artist: string;
  key: string;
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
