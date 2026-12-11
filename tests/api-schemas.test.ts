import { expect, test } from "bun:test";
import { ApiError, AudioUpload, ImageUpload, MusicLibrary, ServerInfo } from "../src/shared/api-schemas.ts";
import { DEFAULT_SETTINGS, QuizSummaries, SavedQuiz } from "../src/shared/quiz-schema.ts";

test("the server info schema checks nested MCP fields", () => {
  const info = {
    version: "1.0.0",
    dataDir: "data",
    musicDir: "data/music",
    port: 8080,
    joinUrl: "http://localhost:8080/",
    mcp: { httpUrl: "http://localhost:8080/mcp", stdioCommand: ["quizzer", "mcp"] },
  };
  expect(ServerInfo.parse(info)).toEqual(info);
  expect(ServerInfo.safeParse({ ...info, mcp: { ...info.mcp, stdioCommand: [42] } }).success).toBe(false);
});

test("the music library schema accepts named URLs and rejects non-string files", () => {
  const music = { dir: "data/music", files: { "classic-lobby": "/music/classic-lobby.mp3" } };
  expect(MusicLibrary.parse(music)).toEqual(music);
  expect(MusicLibrary.safeParse({ ...music, files: { "classic-lobby": false } }).success).toBe(false);
});

test("the image and MP3 upload schemas validate their respective media references", () => {
  const image = { ref: "media/sample.png" };
  const audio = { ref: `media/${"a".repeat(64)}.mp3`, durationMs: 1000, minTimeLimitSec: 10 };
  expect(ImageUpload.parse(image)).toEqual(image);
  const uploaded = AudioUpload.parse(audio);
  expect({ ...uploaded, ref: String(uploaded.ref) }).toEqual(audio);
  expect(ImageUpload.safeParse(audio).success).toBe(false);
  expect(AudioUpload.safeParse({ ...audio, ref: image.ref }).success).toBe(false);
  expect(AudioUpload.safeParse({ ...audio, minTimeLimitSec: 0 }).success).toBe(false);
});

test("an API error must include a string message", () => {
  expect(ApiError.parse({ error: "Quiz not found" })).toEqual({ error: "Quiz not found" });
  expect(ApiError.safeParse({ error: 404 }).success).toBe(false);
});

test("an opened quiz includes a content revision", () => {
  const quiz = { id: "sample", title: "Sample", description: "", createdAt: "", updatedAt: "", settings: DEFAULT_SETTINGS, questions: [] };
  expect(SavedQuiz.parse({ ...quiz, revision: "revision" })).toEqual({ ...quiz, revision: "revision" });
  expect(SavedQuiz.safeParse(quiz).success).toBe(false);
  expect(SavedQuiz.safeParse({ ...quiz, revision: 42 }).success).toBe(false);
});

test("the quiz list accepts a broken quiz summary and rejects an invalid question count", () => {
  const summary = { id: "broken", title: "broken", description: "", questionCount: 0, updatedAt: "", error: "Invalid file" };
  expect(QuizSummaries.parse([summary])).toEqual([summary]);
  expect(QuizSummaries.safeParse([{ ...summary, questionCount: "0" }]).success).toBe(false);
});
