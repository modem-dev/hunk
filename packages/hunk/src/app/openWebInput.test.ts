import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfiguredCliInput } from "../core/run/config";
import { parseCli } from "./cli";
import { resolveOpenWebInput } from "./openWebInput";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hunk-open-web-"));
  mkdirSync(join(directory, "src"));
  writeFileSync(join(directory, "src", "example.ts"), "one\n");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** Resolve one path as `hunk open <path> --web` run from `cwd` would. */
function resolveTestPath(path: string, cwd = directory) {
  return resolveOpenWebInput({ kind: "open", path, options: { web: true } }, cwd);
}

describe("hunk open --web", () => {
  test("parses the browser flags", async () => {
    expect(await parseCli(["bun", "hunk", "open", "a.ts", "--web", "--no-open"])).toMatchObject({
      kind: "open",
      path: "a.ts",
      options: { web: true, open: false },
    });
    await expect(parseCli(["bun", "hunk", "open", "a.ts", "--no-open"])).rejects.toThrow("--web");
    expect(await parseCli(["bun", "hunk", "open", "a.ts", "--web", "--line", "12"])).toMatchObject({
      line: 12,
    });
    await expect(parseCli(["bun", "hunk", "open", "a.ts", "--line", "12"])).rejects.toThrow(
      "--web",
    );
  });

  test("takes the watch and extension flags on either side of the command, only with --web", async () => {
    expect(
      await parseCli(["bun", "hunk", "--no-extensions", "open", "a.ts", "--web", "--watch"]),
    ).toMatchObject({ path: "a.ts", options: { web: true, watch: true, extensions: false } });
    expect(
      await parseCli(["bun", "hunk", "open", "a.ts", "--web", "--extension", "x.ts"]),
    ).toMatchObject({ path: "a.ts", options: { extensionPaths: ["x.ts"] } });
    for (const flags of [
      ["--watch"],
      ["--no-watch"],
      ["--no-extensions"],
      ["--extension", "x.ts"],
      ["--disable-extension=hunk.gh"],
    ]) {
      await expect(parseCli(["bun", "hunk", "open", "a.ts", ...flags])).rejects.toThrow("--web");
      await expect(parseCli(["bun", "hunk", ...flags, "open", "a.ts"])).rejects.toThrow();
    }
  });

  test("reads a flag-like name after -- as the file", async () => {
    for (const name of ["--watch", "--line=3", "--no-extensions", "--help", "--web"]) {
      const input = await parseCli(["bun", "hunk", "open", "--", name]);
      expect(input).toMatchObject({ kind: "open", path: name });
      expect(input).not.toMatchObject({ options: { web: true } });
      expect(await parseCli(["bun", "hunk", "open", "--web", "--", name])).toMatchObject({
        kind: "open",
        path: name,
        options: { web: true, watch: undefined, extensions: undefined },
      });
    }
    await expect(parseCli(["bun", "hunk", "open", "--watch", "--", "a.ts"])).rejects.toThrow(
      "--web",
    );
  });

  test("names a file by its path from the working directory, or by its name outside it", async () => {
    const path = join(directory, "src", "example.ts");

    expect(await resolveTestPath("src/example.ts")).toEqual({
      kind: "diff",
      left: path,
      right: path,
      wholeFileLabel: "src/example.ts",
      wholeFileDirectory: await realpath(join(directory, "src")),
      options: { web: true },
    });
    mkdirSync(join(directory, "other"));
    expect((await resolveTestPath(path, join(directory, "other"))).wholeFileLabel).toBe(
      "example.ts",
    );
  });

  test("refuses directories and missing paths", async () => {
    await expect(resolveTestPath(".")).rejects.toThrow("not a directory");
    await expect(resolveTestPath("missing.ts")).rejects.toThrow("missing or unreadable");
  });

  test.skipIf(process.platform === "win32")("does not follow a symlink", async () => {
    symlinkSync(join(directory, "src", "example.ts"), join(directory, "link.ts"));

    await expect(resolveTestPath("link.ts")).rejects.toThrow("not a regular file");
  });

  test("reads the [open] config table and watches the file", async () => {
    const config = join(directory, "config", "hunk");
    mkdirSync(config, { recursive: true });
    writeFileSync(
      join(config, "config.toml"),
      "[open]\nwrap_lines = true\n[diff]\nwrap_lines = false\nline_numbers = false\n",
    );
    const { input } = resolveConfiguredCliInput(await resolveTestPath("src/example.ts"), {
      cwd: directory,
      env: { XDG_CONFIG_HOME: join(directory, "config") },
    });

    expect(input).toMatchObject({
      wholeFileLabel: "src/example.ts",
      options: { wrapLines: true, lineNumbers: true, watch: true },
    });
  });
});
