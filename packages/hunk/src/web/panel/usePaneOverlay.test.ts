import { describe, expect, test } from "bun:test";
import { builtinAppCommand } from "../../core/run/commandCatalog";
import { paneOverlayCommandEffect } from "./usePaneOverlay";

describe("paneOverlayCommandEffect", () => {
  // Intent: a key that acts on the covered review shows it; one that only scrolls it does nothing.
  test("closes for review commands, ignores scrolling, and leaves the rest alone", () => {
    const effectOf = (id: Parameters<typeof builtinAppCommand>[0]) =>
      paneOverlayCommandEffect(builtinAppCommand(id));

    expect(effectOf("hunk.review.nextHunk")).toBe("close");
    expect(effectOf("hunk.review.startNote")).toBe("close");
    expect(effectOf("hunk.review.stepDown")).toBe("ignore");
    expect(effectOf("hunk.review.jumpToBottom")).toBe("ignore");
    expect(effectOf("hunk.view.toggleFilesPane")).toBe("keep");
    expect(effectOf("hunk.app.toggleHelp")).toBe("keep");
  });
});
