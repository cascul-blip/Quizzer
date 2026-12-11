// why: An ID is also the filename stem for an override in data/music/, so changing an ID would orphan existing uploads.

import type { ThemedTrackId } from "./themed-modes.ts";
import { themedMusicTracks } from "./themed-modes.ts";

const UNTHEMED_TRACKS = [
  { id: "classic-lobby", mode: "Classic", screen: "Lobby" },
  { id: "classic-question", mode: "Classic", screen: "Questions" },
  { id: "classic-leaderboard", mode: "Classic", screen: "Answer reveal & leaderboard" },
  { id: "classic-results", mode: "Classic", screen: "Final podium" },
  { id: "submarine-lobby", mode: "Sled Squad", screen: "Lobby" },
  { id: "submarine-chase", mode: "Sled Squad", screen: "Chase" },
  { id: "submarine-dive", mode: "Sled Squad", screen: "Trail challenge" },
  { id: "submarine-results", mode: "Sled Squad", screen: "Final results" },
  { id: "robot-lobby", mode: "Robot Attack", screen: "Lobby" },
  { id: "robot-quiz", mode: "Robot Attack", screen: "Quiz" },
  { id: "robot-move", mode: "Robot Attack", screen: "Movement & laser attack" },
  { id: "robot-results", mode: "Robot Attack", screen: "Final results" },
  { id: "showdown-draw", mode: "Showdown", screen: "Draw sting (plays once on each reveal)" },
] as const;

export type MusicTrackId = (typeof UNTHEMED_TRACKS)[number]["id"] | ThemedTrackId;

export const MUSIC_TRACKS: readonly { id: MusicTrackId; mode: string; screen: string }[] = [...UNTHEMED_TRACKS, ...themedMusicTracks()];

export const MUSIC_EXTENSIONS: Record<string, string> = {
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  webm: "audio/webm",
  flac: "audio/flac",
};

const TRACK_IDS = new Map<string, MusicTrackId>(MUSIC_TRACKS.map(({ id }) => [id, id]));

export function musicTrackForFile(fileName: string): MusicTrackId | null {
  const m = /^([a-z-]+)\.([a-z0-9]+)$/i.exec(fileName);
  const [, stem, extension] = m ?? [];
  if (stem === undefined || extension === undefined || !Object.hasOwn(MUSIC_EXTENSIONS, extension.toLowerCase())) return null;
  return TRACK_IDS.get(stem.toLowerCase()) ?? null;
}
