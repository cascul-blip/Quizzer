import { describe, expect, test } from "bun:test";
import { INTRO_MS } from "../src/server/game/classic.ts";
import { checkAnswer, matchesAnswer } from "../src/shared/answer-match.ts";
import { normalizeQuestion } from "../src/shared/quiz-schema.ts";
import { classicGame, FakeClock, sampleQuiz } from "./helpers.ts";

describe("matchesAnswer", () => {
  test("ignores case, spacing and punctuation", () => {
    expect(matchesAnswer("  AIRPLANE ", ["Airplane"])).toBe(true);
    expect(matchesAnswer("new   york!", ["New York"])).toBe(true);
  });

  test("ignores plural endings in either direction", () => {
    expect(matchesAnswer("Airplanes", ["Airplane"])).toBe(true);
    expect(matchesAnswer("airplane", ["Airplanes"])).toBe(true);
    expect(matchesAnswer("berries", ["Berry"])).toBe(true);
    expect(matchesAnswer("Boxes", ["box"])).toBe(true);
    expect(matchesAnswer("red apples", ["Red Apple"])).toBe(true);
  });

  test("does not mangle words that only look plural", () => {
    expect(matchesAnswer("bus", ["Buses"])).toBe(true);
    expect(matchesAnswer("glas", ["Glass"])).toBe(false);
    expect(matchesAnswer("cactus", ["cactu"])).toBe(false);
  });

  test("keeps the sign, decimal point and fraction slash of numbers", () => {
    expect(matchesAnswer("3", ["-3"])).toBe(false);
    expect(matchesAnswer("3", ["−3"])).toBe(false);
    expect(matchesAnswer("-3", ["−3"])).toBe(true);
    expect(matchesAnswer("15", ["1.5"])).toBe(false);
    expect(matchesAnswer("314", ["3.14"])).toBe(false);
    expect(matchesAnswer("10", ["1.0"])).toBe(false);
    expect(matchesAnswer("5", [".5"])).toBe(false);
    expect(matchesAnswer("5", ["-.5"])).toBe(false);
    expect(matchesAnswer("12", ["1/2"])).toBe(false);
    expect(matchesAnswer("3.14", ["3.14"])).toBe(true);
    expect(matchesAnswer("1/2", ["½"])).toBe(true);
    expect(matchesAnswer("x = -3", ["x = -3"])).toBe(true);
  });

  test("number punctuation that doesn't change the value is still ignored", () => {
    expect(matchesAnswer("1,000", ["1000"])).toBe(true);
    expect(matchesAnswer("1,000,000", ["1000000"])).toBe(true);
    expect(matchesAnswer("1,5", ["1.5"])).toBe(true);
    expect(matchesAnswer("3.", ["3"])).toBe(true);
    expect(matchesAnswer("+3", ["3"])).toBe(true);
    expect(matchesAnswer("(-3)", ["-3"])).toBe(true);
    expect(matchesAnswer("covid-19", ["COVID19"])).toBe(true);
    expect(matchesAnswer("x-ray", ["xray"])).toBe(true);
    expect(matchesAnswer("v.2", ["v2"])).toBe(true);
    expect(matchesAnswer("e.g.", ["eg"])).toBe(true);
  });

  test("accepts any listed answer and rejects wrong or empty ones", () => {
    expect(matchesAnswer("aeroplane", ["Airplane", "Aeroplane"])).toBe(true);
    expect(matchesAnswer("helicopter", ["Airplane"])).toBe(false);
    expect(matchesAnswer("  ", ["Airplane"])).toBe(false);
  });
});

describe("checkAnswer", () => {
  const text = { type: "text", options: ["Airplane"], correct: [0] };
  const mc = { type: "multiple_choice", options: ["a", "b"], correct: [1] };
  test("typed answers only for text questions, indices only for the others", () => {
    expect(checkAnswer(text, "airplanes")).toBe(true);
    expect(checkAnswer(text, 0)).toBeNull();
    expect(checkAnswer(mc, 1)).toBe(true);
    expect(checkAnswer(mc, 0)).toBe(false);
    expect(checkAnswer(mc, 5)).toBeNull();
    expect(checkAnswer(mc, "b")).toBeNull();
  });
});

describe("text questions", () => {
  test("normalize: options are the accepted answers and correct is filled in", () => {
    const q = normalizeQuestion({ type: "text", text: "Flies?", options: ["Airplane", "Aeroplane"] });
    expect(q.correct).toEqual([0, 1]);
    expect(() => normalizeQuestion({ type: "text", text: "x" })).toThrow();
  });

  test("a classic game scores a typed answer and hides the accepted answers until the reveal", () => {
    const clock = new FakeClock();
    const q = normalizeQuestion({ type: "text", text: "Flies?", options: ["Airplane"] });
    const game = classicGame(sampleQuiz({ questions: [q] }), { clock });
    const a = game.session.join("A");
    const b = game.session.join("B");
    game.start();
    clock.advance(INTRO_MS);
    expect(game.hostView().question?.options).toEqual([]);
    expect(game.session.answer(a.id, 0, "Airplanes")).toBe(true);
    expect(game.session.answer(b.id, 0, 0)).toBe(false);
    expect(game.session.answer(b.id, 0, "helicopter")).toBe(true);
    game.session.skip();
    const va = game.playerView(a.id);
    const vb = game.playerView(b.id);
    expect(va.kind === "classic" && va.result?.wasCorrect).toBe(true);
    expect(va.kind === "classic" && va.myText).toBe("Airplanes");
    expect(vb.kind === "classic" && vb.result?.wasCorrect).toBe(false);
    expect(game.hostView().question?.options).toEqual(["Airplane"]);
  });
});

describe("text questions in the streamed modes", () => {
  test("a typed answer is checked, and the question view never carries the accepted answers", async () => {
    const { QuestionStream } = await import("../src/server/game/stream.ts");
    const clock = new FakeClock();
    const q = normalizeQuestion({ type: "text", text: "Flies?", options: ["Airplane"] });
    const stream = new QuestionStream([q], false, () => 0.5, clock, { canAnswer: () => true });
    const p = stream.registerPlayer({});
    stream.open(p);
    expect(stream.questionView(p)?.options).toEqual([]);
    expect(stream.answer(p, stream.questionView(p)!.seq, 0)).toBeNull();
    expect(stream.answer(p, stream.questionView(p)!.seq, "AIRPLANES")).toBe(true);
    clock.advance(5000);
    expect(stream.answer(p, stream.questionView(p)!.seq, "boat")).toBe(false);
    expect(stream.feedbackView(p)?.answers).toEqual(["Airplane"]);
  });
});
