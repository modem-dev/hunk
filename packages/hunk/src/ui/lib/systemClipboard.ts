import { spawn } from "node:child_process";

/** A clipboard tool that reads the text to copy from stdin. */
export interface SystemClipboardCommand {
  command: string;
  args: string[];
}

/** Linux clipboard tools tried in order: Wayland first, then the X11 tools. */
export const LINUX_SYSTEM_CLIPBOARD_COMMANDS: readonly SystemClipboardCommand[] = [
  { command: "wl-copy", args: [] },
  { command: "xclip", args: ["-selection", "clipboard"] },
  { command: "xsel", args: ["--clipboard", "--input"] },
];

/**
 * Write text through the first clipboard tool that accepts it, for terminals without OSC 52.
 *
 * Resolves true only when a tool exits with status 0. A missing binary emits an error event and
 * resolves false, so the caller can try the next tool or report that copy is unavailable.
 */
export async function writeSystemClipboard(
  text: string,
  commands: readonly SystemClipboardCommand[] = LINUX_SYSTEM_CLIPBOARD_COMMANDS,
): Promise<boolean> {
  for (const { command, args } of commands) {
    if (await runClipboardCommand(command, args, text)) return true;
  }
  return false;
}

/** Pipe text into one clipboard command and resolve whether it exited successfully. */
function runClipboardCommand(command: string, args: string[], text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"] });
    child.once("error", () => resolve(false));
    child.once("close", (code) => resolve(code === 0));
    // A tool that exits before reading stdin raises EPIPE here; the close code already reports it.
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  });
}
