import { z } from "zod";
import { MAX_TIME_LIMIT, MEDIA_REF_RE } from "./quiz-constants.ts";
import { AudioRefSchema } from "./quiz-schema.ts";

export const ServerInfo = z.object({
  version: z.string(),
  dataDir: z.string(),
  musicDir: z.string(),
  port: z.number().int(),
  joinUrl: z.string(),
  mcp: z.object({ httpUrl: z.string(), stdioCommand: z.array(z.string()) }),
});
export type ServerInfo = z.infer<typeof ServerInfo>;

export const MusicLibrary = z.object({ dir: z.string(), files: z.record(z.string(), z.string()) });
export type MusicLibrary = z.infer<typeof MusicLibrary>;

export const ImageUpload = z.object({ ref: z.string().regex(MEDIA_REF_RE) });
export type ImageUpload = z.infer<typeof ImageUpload>;

export const AudioUpload = z.object({
  ref: AudioRefSchema,
  durationMs: z.number().positive(),
  minTimeLimitSec: z.number().int().min(1).max(MAX_TIME_LIMIT),
});
export type AudioUpload = z.infer<typeof AudioUpload>;

export const ApiError = z.object({ error: z.string() });
