import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, useState } from "react";
import { HeldRender } from "./HeldRender";

describe("HeldRender", () => {
  test("keeps the last children while held, except when their height changes", async () => {
    let show!: (label: string, held: boolean, height: number) => void;

    /** Expose the props of one held row to the test. */
    function HeldRow() {
      const [row, setRow] = useState({ label: "first", held: true, height: 1 });
      show = (label, held, height) => setRow({ label, held, height });
      return (
        <HeldRender held={row.held} height={row.height}>
          <text>{row.label}</text>
        </HeldRender>
      );
    }

    const setup = await testRender(<HeldRow />, { width: 10, height: 1 });
    const shown = async (...row: Parameters<typeof show>) => {
      await act(async () => show(...row));
      await act(async () => setup.renderOnce());
      return setup.captureCharFrame().trim();
    };

    try {
      expect(await shown("second", true, 1)).toBe("first");
      expect(await shown("third", false, 1)).toBe("third");
      expect(await shown("fourth", true, 1)).toBe("third");
      expect(await shown("taller", true, 2)).toBe("taller");
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });
});
