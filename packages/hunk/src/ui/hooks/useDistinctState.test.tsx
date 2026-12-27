import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, useLayoutEffect, useState } from "react";
import { useDistinctState } from "./useDistinctState";

/** Mount one component that answers every new question from an effect, and count its renders. */
async function renderAnswers(answerFor: (question: number) => string) {
  let ask!: (question: number) => void;
  let setAnswer!: (next: string | ((current: string) => string)) => void;
  let renders = 0;

  function Answers() {
    const [question, setQuestion] = useState(0);
    const [answer, updateAnswer] = useDistinctState("");
    ask = setQuestion;
    setAnswer = updateAnswer;
    renders += 1;
    useLayoutEffect(() => updateAnswer(answerFor(question)), [question, updateAnswer]);
    return <text>{`answer ${answer}`}</text>;
  }

  const setup = await testRender(<Answers />, { width: 30, height: 1 });
  await act(async () => setup.renderOnce());
  return {
    ask: (question: number) => act(async () => ask(question)),
    frame: async () => {
      await act(async () => setup.renderOnce());
      return setup.captureCharFrame().trim();
    },
    /** Run one step and return how many times it rendered the component. */
    rendersDuring: async (step: () => Promise<void>) => {
      const before = renders;
      await step();
      return renders - before;
    },
    set: (...values: Parameters<typeof setAnswer>[0][]) =>
      act(async () => values.forEach((value) => setAnswer(value))),
    destroy: () => act(async () => setup.renderer.destroy()),
  };
}

describe("useDistinctState", () => {
  test("an effect that repeats the current answer costs no second render", async () => {
    const answers = await renderAnswers((question) => (question < 5 ? "low" : "high"));
    try {
      for (const question of [1, 2, 3, 4]) {
        expect(await answers.rendersDuring(() => answers.ask(question))).toBe(1);
      }
      expect(await answers.frame()).toBe("answer low");

      expect(await answers.rendersDuring(() => answers.ask(5))).toBe(2);
      expect(await answers.frame()).toBe("answer high");
    } finally {
      await answers.destroy();
    }
  });

  test("updaters in one batch each see the value the one before them set", async () => {
    const answers = await renderAnswers(() => "a");
    try {
      await answers.set(
        (current) => `${current}b`,
        (current) => `${current}c`,
      );
      expect(await answers.frame()).toBe("answer abc");

      await answers.set("x", "abc");
      expect(await answers.frame()).toBe("answer abc");
    } finally {
      await answers.destroy();
    }
  });
});
