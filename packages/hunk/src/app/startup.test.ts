import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitHubPrExtension } from "@hunk/gh";
import { createEmptyExtensionLoadResult } from "../extensions/types";
import { resolveExtensionCliCommands } from "../extensions/cliCommands";
import { resolveConfiguredCliInput, type HunkConfigResolution } from "../core/run/config";
import { HunkUserError } from "../core/run/errors";
import { getDetectedTerminalColors, setDetectedTerminalColors } from "../core/theme/terminalColors";
import { prepareStartupPlan, shouldUseInteractiveHistory } from "./startup";
import type { AppBootstrap } from "../core/bootstrap";
import type { CliInput, ParsedCliInput } from "../core/run/commandInputs";
import type {
  ExtensionCliCommand,
  ExtensionCliCommandHandler,
  HunkExtensionAPI,
  NamedCustomThemeConfig,
} from "../extension-api/types";

const testDirectories: string[] = [];
afterEach(() => {
  for (const directory of testDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Create one directory the test owns and removes afterwards. */
function createTestDirectory(prefix: string) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  testDirectories.push(directory);
  return directory;
}

/** Create a Git repository with one commit so history startup has something to open. */
function createTestHistoryRepository() {
  const directory = createTestDirectory("hunk-startup-history-");
  for (const args of [
    ["init", "-q"],
    [
      "-c",
      "user.name=History Test",
      "-c",
      "user.email=history@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "Initial commit",
    ],
  ]) {
    const result = Bun.spawnSync(["git", ...args], { cwd: directory, stderr: "pipe" });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  }
  return directory;
}

/**
 * Build a config resolution for tests that are not exercising config layering.
 *
 * Extensions are disabled so startup planning never reaches the user's real
 * extensions directory during unit tests.
 */
function createTestConfigResolution(
  input: CliInput,
  overrides: Partial<HunkConfigResolution> = {},
): HunkConfigResolution {
  return {
    input,
    customThemes: [],
    extensions: { enabled: false, paths: [], repoPaths: [], extensionConfigs: {} },
    keybindings: {},
    ...overrides,
  };
}

function createBootstrap(input: CliInput): AppBootstrap {
  return {
    input,
    reloadContext: { cwd: process.cwd() },
    changeset: {
      id: "changeset:startup",
      sourceLabel: "repo",
      title: "repo working tree",
      files: [],
    },
    initialMode: input.options.mode ?? "auto",
  };
}

describe("history surface selection", () => {
  test("opens one automatic browser only when both standard streams are terminals", () => {
    expect(
      shouldUseInteractiveHistory({ forceStatic: false, stdinIsTTY: true, stdoutIsTTY: true }),
    ).toBe(true);
    expect(
      shouldUseInteractiveHistory({ forceStatic: false, stdinIsTTY: false, stdoutIsTTY: true }),
    ).toBe(false);
    expect(
      shouldUseInteractiveHistory({ forceStatic: false, stdinIsTTY: true, stdoutIsTTY: false }),
    ).toBe(false);
    expect(
      shouldUseInteractiveHistory({ forceStatic: true, stdinIsTTY: true, stdoutIsTTY: true }),
    ).toBe(false);
  });
});

describe("startup planning", () => {
  test("runs an extension CLI command and retires its registry before returning", async () => {
    const invocation = {
      kind: "extension-cli" as const,
      commandName: "tools",
      args: ["status"],
      extensionPaths: ["/tools.ts"],
      extensionsEnabled: true,
    };
    const extensions = createEmptyExtensionLoadResult();
    let shutdowns = 0;
    extensions.registry.extensions.push({ id: "tools", sourcePath: "/tools.ts", origin: "flag" });
    extensions.registry.cliCommands.push({
      extensionId: "tools",
      command: { name: "tools", summary: "Tools" },
      handler: (args) => {
        expect(args).toEqual(["status"]);
        return { kind: "exit", code: 6 };
      },
    });
    extensions.registry.eventHandlers.shutdown.push({
      extensionId: "tools",
      handler: () => {
        shutdowns += 1;
      },
    });

    const plan = await prepareStartupPlan(["bun", "hunk", "tools", "status"], {
      parseCliImpl: async () => invocation,
      resolveExtensionCliBootstrapImpl: async ({ baseVcsCatalog }) => ({
        configured: {
          extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
        },
        extensions,
        commands: resolveExtensionCliCommands(extensions.registry),
        collisionIssues: [],
        discoveryCatalog: baseVcsCatalog,
      }),
    });

    expect(plan).toEqual({ kind: "extension-cli-exit", exitCode: 6 });
    expect(shutdowns).toBe(1);
  });

  test("delegates once to a built-in headless plan and retires before returning", async () => {
    const invocation = {
      kind: "extension-cli" as const,
      commandName: "tools",
      args: [],
      extensionPaths: ["/tools.ts"],
      extensionsEnabled: true,
    };
    const extensions = createEmptyExtensionLoadResult();
    let shutdowns = 0;
    extensions.registry.extensions.push({ id: "tools", sourcePath: "/tools.ts", origin: "flag" });
    extensions.registry.cliCommands.push({
      extensionId: "tools",
      command: { name: "tools", summary: "Tools" },
      handler: () => ({ kind: "delegate", argv: ["--version"] }),
    });
    extensions.registry.eventHandlers.shutdown.push({
      extensionId: "tools",
      handler: () => {
        shutdowns += 1;
      },
    });

    const plan = await prepareStartupPlan(["bun", "hunk", "tools"], {
      parseCliImpl: async (argv) =>
        argv.includes("--version") ? { kind: "help", text: "1.2.3\n" } : invocation,
      resolveExtensionCliBootstrapImpl: async ({ baseVcsCatalog }) => ({
        configured: {
          extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
        },
        extensions,
        commands: resolveExtensionCliCommands(extensions.registry),
        collisionIssues: [],
        discoveryCatalog: baseVcsCatalog,
      }),
    });

    expect(plan).toEqual({ kind: "help", text: "1.2.3\n" });
    expect(shutdowns).toBe(1);
  });

  test("carries validated review metadata only into a delegated patch bootstrap", async () => {
    const invocation = {
      kind: "extension-cli" as const,
      commandName: "tools",
      args: [],
      extensionPaths: ["/tools.ts"],
      extensionsEnabled: true,
    };
    const patchInput: CliInput = { kind: "patch", file: "/tmp/review.diff", options: {} };
    const review = {
      kind: "change-request" as const,
      provider: "GitHub",
      title: "Add metadata",
      url: "https://github.com/modem-dev/hunk/pull/123",
      id: "#123",
      author: "octocat",
      base: "main",
      head: "metadata",
    };
    const extensions = createEmptyExtensionLoadResult();
    extensions.registry.extensions.push({ id: "tools", sourcePath: "/tools.ts", origin: "flag" });
    extensions.registry.cliCommands.push({
      extensionId: "tools",
      command: { name: "tools", summary: "Tools" },
      handler: () => ({ kind: "delegate", argv: ["patch", "/tmp/review.diff"], review }),
    });

    const plan = await prepareStartupPlan(["bun", "hunk", "tools"], {
      parseCliImpl: async (argv) => (argv.includes("patch") ? patchInput : invocation),
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) =>
        createTestConfigResolution(input, {
          extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
        }),
      resolveExtensionCliBootstrapImpl: async ({ baseVcsCatalog }) => ({
        configured: {
          extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
        },
        extensions,
        commands: resolveExtensionCliCommands(extensions.registry),
        collisionIssues: [],
        discoveryCatalog: baseVcsCatalog,
      }),
      loadStartupExtensionsImpl: async () => extensions,
      loadAppBootstrapImpl: async (input) => createBootstrap(input),
      usesPipedPatchInputImpl: () => false,
      stdoutIsTTY: true,
    });

    expect(plan.kind).toBe("app");
    if (plan.kind !== "app") throw new Error("Expected app plan.");
    expect(plan.bootstrap.review).toEqual(review);
    expect(Object.isFrozen(plan.bootstrap.review)).toBe(true);
  });

  test("rejects review metadata when delegation targets a non-patch built-in", async () => {
    const invocation = {
      kind: "extension-cli" as const,
      commandName: "tools",
      args: [],
      extensionPaths: ["/tools.ts"],
      extensionsEnabled: true,
    };
    const extensions = createEmptyExtensionLoadResult();
    extensions.registry.extensions.push({ id: "tools", sourcePath: "/tools.ts", origin: "flag" });
    extensions.registry.cliCommands.push({
      extensionId: "tools",
      command: { name: "tools", summary: "Tools" },
      handler: () => ({
        kind: "delegate",
        argv: ["--version"],
        review: {
          kind: "commit",
          provider: "GitHub",
          title: "Commit",
          revision: "abc",
          displayRevision: "abc",
        },
      }),
    });

    await expect(
      prepareStartupPlan(["bun", "hunk", "tools"], {
        parseCliImpl: async (argv) =>
          argv.includes("--version") ? { kind: "help", text: "1.2.3\n" } : invocation,
        resolveExtensionCliBootstrapImpl: async ({ baseVcsCatalog }) => ({
          configured: {
            extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
          },
          extensions,
          commands: resolveExtensionCliCommands(extensions.registry),
          collisionIssues: [],
          discoveryCatalog: baseVcsCatalog,
        }),
      }),
    ).rejects.toThrow("only to a delegated patch command");
  });

  test("lists the loaded extension commands when the requested token is unclaimed", async () => {
    const invocation = {
      kind: "extension-cli" as const,
      commandName: "toolz",
      args: [],
      extensionPaths: ["/tools.ts"],
      extensionsEnabled: true,
    };
    const extensions = createEmptyExtensionLoadResult();
    extensions.registry.extensions.push({ id: "tools", sourcePath: "/tools.ts", origin: "flag" });
    extensions.registry.cliCommands.push({
      extensionId: "tools",
      command: { name: "tools", summary: "Demonstrate workflows", usage: "<status|review>" },
      handler: () => ({ kind: "exit" }),
    });

    const plan = prepareStartupPlan(["bun", "hunk", "toolz"], {
      parseCliImpl: async () => invocation,
      resolveExtensionCliBootstrapImpl: async ({ baseVcsCatalog }) => ({
        configured: {
          extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
        },
        extensions,
        commands: resolveExtensionCliCommands(extensions.registry),
        collisionIssues: [],
        discoveryCatalog: baseVcsCatalog,
      }),
    });

    await expect(plan).rejects.toMatchObject({
      message: "Unknown command: toolz",
      suggestions: [
        "Extension commands available here:",
        "hunk tools <status|review> — Demonstrate workflows",
      ],
    });
  });

  test("resolves bundled commands when user extensions are disabled", async () => {
    let resolved = false;

    await expect(
      prepareStartupPlan(["bun", "hunk", "--no-extensions", "tools"], {
        parseCliImpl: async () => ({
          kind: "extension-cli",
          commandName: "tools",
          args: [],
          extensionPaths: [],
          extensionsEnabled: false,
        }),
        resolveExtensionCliBootstrapImpl: async () => {
          resolved = true;
          throw new Error("bootstrap reached");
        },
      }),
    ).rejects.toThrow("bootstrap reached");
    expect(resolved).toBe(true);
  });

  test("announces an interactive review before its changeset loads, and no other", async () => {
    const plan = async (options: { stdoutIsTTY: boolean; web?: boolean }) => {
      const order: string[] = [];
      const input: CliInput = {
        kind: "vcs",
        staged: false,
        options: { vcs: "git", ...(options.web && { web: true }) },
      };
      await prepareStartupPlan(["bun", "hunk", "diff"], {
        parseCliImpl: async () => input,
        resolveRuntimeCliInputImpl: (value) => value,
        resolveConfiguredCliInputImpl: (value) => createTestConfigResolution(value),
        loadAppBootstrapImpl: async (value) => {
          order.push("changeset");
          return createBootstrap(value);
        },
        usesPipedPatchInputImpl: () => false,
        stdoutIsTTY: options.stdoutIsTTY,
        onInteractiveReviewLoading: () => order.push("interface"),
      });
      return order;
    };

    expect(await plan({ stdoutIsTTY: true })).toEqual(["interface", "changeset"]);
    expect(await plan({ stdoutIsTTY: true, web: true })).toEqual(["changeset"]);
  });

  test("serves a bundled `gh pr --web` review through the headless web plan", async () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-export const a = 1;",
      "+export const a = 2;",
      "",
    ].join("\n");
    const requests: string[] = [];
    const extensions = createEmptyExtensionLoadResult();
    extensions.registry.extensions.push({ id: "hunk.gh", sourcePath: "@hunk/gh", origin: "flag" });
    // Register the real bundled extension, with GitHub answered from fixtures.
    createGitHubPrExtension({
      env: {},
      temporaryRoot: createTestDirectory("hunk-startup-gh-patch-"),
      fetchImpl: async (url, init) => {
        requests.push(String(url));
        if (new Headers(init?.headers).get("accept") === "application/vnd.github+json") {
          return Response.json({
            title: "Serve GitHub reviews in the browser",
            html_url: "https://github.com/modem-dev/hunk/pull/1350",
            user: { login: "octocat" },
            state: "closed",
            draft: false,
            merged: true,
            base: { ref: "main" },
            head: { ref: "feat/gh-web-review" },
          });
        }
        return new Response(patch);
      },
    })({
      registerCliCommand: (command: ExtensionCliCommand, handler: ExtensionCliCommandHandler) =>
        extensions.registry.cliCommands.push({ extensionId: "hunk.gh", command, handler }),
      on: (event: string, handler: unknown) => {
        if (event === "shutdown") {
          extensions.registry.eventHandlers.shutdown.push({
            extensionId: "hunk.gh",
            handler: handler as never,
          });
        }
      },
    } as unknown as HunkExtensionAPI);
    const extensionConfig = {
      extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
    };

    const plan = await prepareStartupPlan(
      ["bun", "hunk", "gh", "pr", "1350", "--repo", "modem-dev/hunk", "--web", "--no-open"],
      {
        cwd: createTestDirectory("hunk-startup-gh-cwd-"),
        env: { HOME: createTestDirectory("hunk-startup-gh-home-") },
        resolveExtensionCliBootstrapImpl: async ({ baseVcsCatalog }) => ({
          configured: extensionConfig,
          extensions,
          commands: resolveExtensionCliCommands(extensions.registry),
          collisionIssues: [],
          discoveryCatalog: baseVcsCatalog,
        }),
        resolveConfiguredCliInputImpl: (input, options) => ({
          ...resolveConfiguredCliInput(input, options),
          ...extensionConfig,
        }),
        loadStartupExtensionsImpl: async () => extensions,
        stdinIsTTY: false,
        stdoutIsTTY: false,
        stderr: { write: (_text: string, done?: () => void) => done?.() } as never,
      },
    );

    expect(requests).toHaveLength(2);
    expect(plan.kind).toBe("web");
    if (plan.kind !== "web") throw new Error("Expected a web plan.");
    // `--web` implies watch for the reopenable fetched patch, as for any `hunk patch <file>`.
    expect(plan.cliInput).toMatchObject({
      kind: "patch",
      options: { web: true, open: false, watch: true },
    });
    expect(plan.bootstrap.changeset.files.map((file) => file.path)).toEqual(["src/a.ts"]);
    expect(plan.bootstrap.review).toMatchObject({
      kind: "change-request",
      id: "#1350",
      title: "Serve GitHub reviews in the browser",
    });
    await (await import("../extensions/events")).retireExtensionLoadResult(extensions);
  });

  test("reports a disabled bundled command with a one-run recovery", async () => {
    const invocation = {
      kind: "extension-cli" as const,
      commandName: "gh",
      args: ["pr", "123"],
      extensionPaths: [],
      extensionsEnabled: true,
    };
    const extensions = createEmptyExtensionLoadResult();

    const plan = prepareStartupPlan(["bun", "hunk", "gh", "pr", "123"], {
      parseCliImpl: async () => invocation,
      resolveExtensionCliBootstrapImpl: async ({ baseVcsCatalog }) => ({
        configured: {
          extensions: {
            enabled: true,
            userDisabled: ["hunk.gh"],
            disabled: ["hunk.gh"],
            paths: [],
            repoPaths: [],
            extensionConfigs: {},
          },
        },
        extensions,
        commands: resolveExtensionCliCommands(extensions.registry),
        collisionIssues: [],
        discoveryCatalog: baseVcsCatalog,
      }),
    });

    await expect(plan).rejects.toMatchObject({
      message: 'Extension "hunk.gh" is disabled.',
      suggestions: [
        "Enable it for this run by adding `--enable-extension hunk.gh` before `gh`.",
        "Enable it permanently by removing hunk.gh from [extensions].disabled.",
      ],
    });
  });

  test("returns help output without entering app startup", async () => {
    let loaded = false;

    const plan = await prepareStartupPlan(["bun", "hunk"], {
      parseCliImpl: async () => ({ kind: "help", text: "Usage: hunk\n" }),
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    expect(plan).toEqual({ kind: "help", text: "Usage: hunk\n" });
    expect(loaded).toBe(false);
  });

  test("passes the daemon serve command through without app bootstrap work", async () => {
    let loaded = false;

    const plan = await prepareStartupPlan(["bun", "hunk", "daemon", "serve"], {
      parseCliImpl: async () => ({ kind: "daemon-serve" }),
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    expect(plan).toEqual({ kind: "daemon-serve" });
    expect(loaded).toBe(false);
  });

  test("passes session commands through without app bootstrap work", async () => {
    let loaded = false;

    const plan = await prepareStartupPlan(["bun", "hunk", "session", "list"], {
      parseCliImpl: async () => ({
        kind: "session",
        action: "list",
        output: "text",
      }),
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    expect(plan).toEqual({
      kind: "session-command",
      input: { kind: "session", action: "list", output: "text" },
    });
    expect(loaded).toBe(false);
  });

  test("routes non-diff pager stdin to the plain-text pager path", async () => {
    let loaded = false;

    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({
        kind: "pager",
        options: { theme: "github-light-default" },
      }),
      readStdinText: async () => "* main\n  feature/demo\n",
      looksLikePatchInputImpl: () => false,
      stdoutIsTTY: true,
      env: { TERM: "xterm-256color" },
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    expect(plan).toEqual({
      kind: "plain-text-pager",
      text: "* main\n  feature/demo\n",
    });
    expect(loaded).toBe(false);
  });

  test("passes non-diff pager stdin through for captured pager hosts", async () => {
    let loaded = false;
    const text = "* main\n  feature/demo\n";

    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({
        kind: "pager",
        options: { theme: "github-light-default" },
      }),
      readStdinText: async () => text,
      looksLikePatchInputImpl: () => false,
      stdoutIsTTY: true,
      env: { TERM: "dumb", LAZYGIT_NEW_DIR_FILE: "/tmp/lazygit-dir" },
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    // Captured hosts draw this text themselves, so Git's colors have to survive.
    expect(plan).toEqual({ kind: "passthrough", text, preserveColor: true });
    expect(loaded).toBe(false);
  });

  test("passes non-diff pager stdin through for a plain dumb terminal", async () => {
    let loaded = false;
    const text = "* main\n  feature/demo\n";

    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({ kind: "pager", options: {} }),
      readStdinText: async () => text,
      looksLikePatchInputImpl: () => false,
      stdoutIsTTY: true,
      env: { TERM: "dumb" },
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    // A genuinely dumb terminal would print the escape sequences as literal text.
    expect(plan).toEqual({ kind: "passthrough", text, preserveColor: false });
    expect(loaded).toBe(false);
  });

  test("normalizes diff-like pager stdin into patch app startup", async () => {
    const seenInputs: CliInput[] = [];

    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({
        kind: "pager",
        options: { theme: "github-light-default" },
      }),
      readStdinText: async () => "diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n",
      looksLikePatchInputImpl: () => true,
      stdoutIsTTY: true,
      env: { TERM: "xterm-256color" },
      openControllingTerminalImpl: () => ({
        stdin: {} as never,
        close: () => {},
      }),
      resolveRuntimeCliInputImpl(input) {
        seenInputs.push(input);
        return input;
      },
      resolveConfiguredCliInputImpl(input) {
        seenInputs.push(input);
        return createTestConfigResolution(input);
      },
      loadAppBootstrapImpl: async (input) => {
        seenInputs.push(input);
        return createBootstrap(input);
      },
      usesPipedPatchInputImpl: () => false,
    });

    expect(plan.kind).toBe("app");
    if (plan.kind !== "app") {
      throw new Error("Expected app startup plan.");
    }

    expect(plan.cliInput).toMatchObject({
      kind: "patch",
      file: "-",
      text: "diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n",
      options: {
        theme: "github-light-default",
        pager: true,
      },
    });
    expect(seenInputs).toHaveLength(3);
  });

  test("passes diff-like pager stdin through when stdout is not interactive", async () => {
    let loaded = false;
    const patchText = "diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n";

    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({ kind: "pager", options: {} }),
      readStdinText: async () => patchText,
      looksLikePatchInputImpl: () => true,
      stdoutIsTTY: false,
      env: { TERM: "xterm-256color" },
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    expect(plan).toEqual({ kind: "passthrough", text: patchText, preserveColor: false });
    expect(loaded).toBe(false);
  });

  test("passes diff-like pager stdin through for a plain dumb terminal", async () => {
    let loaded = false;
    const patchText = "diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n";

    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({ kind: "pager", options: {} }),
      readStdinText: async () => patchText,
      looksLikePatchInputImpl: () => true,
      stdoutIsTTY: true,
      env: { TERM: "dumb" },
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    expect(plan).toEqual({ kind: "passthrough", text: patchText, preserveColor: false });
    expect(loaded).toBe(false);
  });

  test("routes diff-like pager stdin to static output when the host advertises a captured pager", async () => {
    let loaded = false;
    const patchText = "diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n";
    const customThemes = [{ id: "custom", base: "github-light-default", text: "#123456" }];

    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({
        kind: "pager",
        options: { theme: "custom" },
      }),
      readStdinText: async () => patchText,
      looksLikePatchInputImpl: () => true,
      stdoutIsTTY: true,
      env: { TERM: "dumb", LV: "-c" },
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) =>
        createTestConfigResolution(
          {
            ...input,
            options: { ...input.options, lineNumbers: false, theme: "custom" },
          },
          { customThemes },
        ),
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    expect(plan).toEqual({
      kind: "static-diff-pager",
      text: patchText,
      options: { theme: "custom", pager: true, lineNumbers: false },
      customThemes,
    });
    expect(loaded).toBe(false);
  });

  test("routes diff-like pager stdin to static output when no controlling terminal is available", async () => {
    let loaded = false;
    const patchText = "diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n";

    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({ kind: "pager", options: {} }),
      readStdinText: async () => patchText,
      looksLikePatchInputImpl: () => true,
      stdoutIsTTY: true,
      env: { TERM: "xterm-256color" },
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
      openControllingTerminalImpl: () => null,
      loadAppBootstrapImpl: async () => {
        loaded = true;
        throw new Error("unreachable");
      },
    });

    expect(plan).toEqual({
      kind: "static-diff-pager",
      text: patchText,
      options: { pager: true },
    });
    expect(loaded).toBe(false);
  });

  test("renders tagged static output when the host negotiates diff line metadata", async () => {
    const patchText = "diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n";

    // LazyGit's pager runs on a PTY, but its probe captures stdout; both must render statically.
    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({ kind: "pager", options: {} }),
      readStdinText: async () => patchText,
      looksLikePatchInputImpl: () => true,
      stdoutIsTTY: false,
      env: { OSC1717: "V1" },
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
      openControllingTerminalImpl: () => {
        throw new Error("a negotiating host never gets the interactive pager");
      },
    });

    expect(plan).toEqual({
      kind: "static-diff-pager",
      text: patchText,
      options: { pager: true },
      diffLineMetadata: true,
    });
  });

  test("answers a diff line metadata probe on empty stdin with a handshake passthrough", async () => {
    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({ kind: "pager", options: {} }),
      readStdinText: async () => "",
      looksLikePatchInputImpl: () => false,
      stdoutIsTTY: false,
      env: { OSC1717: "V2,V1" },
    });

    expect(plan).toEqual({
      kind: "passthrough",
      text: "",
      preserveColor: true,
      diffLineMetadata: true,
    });
  });

  test("ignores a diff line metadata offer without a shared version", async () => {
    const plan = await prepareStartupPlan(["bun", "hunk", "pager"], {
      parseCliImpl: async () => ({ kind: "pager", options: {} }),
      readStdinText: async () => "",
      looksLikePatchInputImpl: () => false,
      stdoutIsTTY: true,
      env: { TERM: "dumb", OSC1717: "V2" },
    });

    expect(plan).toEqual({ kind: "passthrough", text: "", preserveColor: false });
  });

  test("passes configured custom theme data into app bootstrap", async () => {
    const cliInput: CliInput = {
      kind: "patch",
      file: "-",
      options: {
        theme: "custom",
      },
    };
    const customThemes = [
      {
        id: "custom",
        base: "github-dark-default",
        accent: "#123456",
      },
    ];

    await prepareStartupPlan(["bun", "hunk", "patch", "-"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input, { customThemes }),
      loadAppBootstrapImpl: async (input, options) => {
        expect(input).toBe(cliInput);
        expect(options).toMatchObject({ customThemes });
        expect(options?.vcsCatalog?.defaultAdapterId).toBe("git");
        return {
          ...createBootstrap(input),
          customThemes,
        };
      },
      usesPipedPatchInputImpl: () => false,
    });
  });

  test("carries configured startup notices into the app bootstrap", async () => {
    const cliInput: CliInput = {
      kind: "patch",
      file: "-",
      options: {},
    };
    const startupNotice = {
      key: "deprecated:custom-theme-syntax",
      message: "Legacy custom theme syntax detected",
    };

    const plan = await prepareStartupPlan(["bun", "hunk", "patch", "-"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) =>
        createTestConfigResolution(input, { startupNotices: [startupNotice] }),
      loadAppBootstrapImpl: async (input) => createBootstrap(input),
      usesPipedPatchInputImpl: () => false,
      stdoutIsTTY: true,
    });

    expect(plan.kind).toBe("app");
    if (plan.kind === "app") {
      expect(plan.bootstrap.startupNotices).toEqual([startupNotice]);
    }
  });

  test("reopens a saved session from its saved input and directory", async () => {
    const sessionId = "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a";
    const savedCwd = createTestDirectory("hunk-resume-cwd-");
    const savedInput: CliInput = {
      kind: "vcs",
      range: "main...HEAD",
      staged: false,
      options: { mode: "unified", theme: "nord" },
    };
    const review = {
      selection: { fileKey: "file:abc", filePath: "src/a.ts", hunkIndex: 1 },
      showAgentNotes: true,
      liveNotes: [],
      userNotes: [],
      noteFileContentIdentities: {},
    };
    const resolvedCwds: Array<string | undefined> = [];

    const plan = await prepareStartupPlan(["bun", "hunk", "resume", sessionId], {
      // Another directory than the saved one: a terminal without `cwd` support, or a typed resume.
      cwd: createTestDirectory("hunk-resume-elsewhere-"),
      readResumeStateImpl: (id) => {
        expect(id).toBe(sessionId);
        return {
          formatVersion: 1,
          sessionId,
          pid: 4242,
          savedAt: "2026-01-02T03:04:05.000Z",
          cwd: savedCwd,
          input: savedInput,
          review,
        };
      },
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input, options) => {
        resolvedCwds.push(options?.cwd);
        return createTestConfigResolution(input);
      },
      loadAppBootstrapImpl: async (input) => createBootstrap(input),
      usesPipedPatchInputImpl: () => false,
      stdinIsTTY: true,
      stdoutIsTTY: true,
    });

    expect(plan.kind).toBe("app");
    if (plan.kind !== "app") return;
    expect(plan.cliInput).toMatchObject({ kind: "vcs", range: "main...HEAD" });
    expect(plan.cliInput.options).toMatchObject({ mode: "unified", theme: "nord" });
    expect(plan.resumed).toEqual({
      sessionId,
      owner: { pid: 4242, savedAt: "2026-01-02T03:04:05.000Z" },
      review,
    });
    // Config and VCS discovery ran where the review was first launched.
    expect(new Set(resolvedCwds)).toEqual(new Set([savedCwd]));
  });

  test("a typed review command carries no resumed session", async () => {
    const cliInput: CliInput = { kind: "patch", file: "change.patch", options: {} };

    const plan = await prepareStartupPlan(["bun", "hunk", "patch", "change.patch"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
      loadAppBootstrapImpl: async (input) => createBootstrap(input),
      usesPipedPatchInputImpl: () => false,
      stdoutIsTTY: true,
    });

    expect(plan.kind).toBe("app");
    expect(plan.kind === "app" ? plan.resumed : "not app").toBeUndefined();
  });

  test("explains a resume with no saved state instead of opening another review", async () => {
    const sessionId = "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a";
    let loaded = false;

    const failure = await prepareStartupPlan(["bun", "hunk", "resume", sessionId], {
      readResumeStateImpl: () => undefined,
      loadAppBootstrapImpl: async (input) => {
        loaded = true;
        return createBootstrap(input);
      },
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HunkUserError);
    expect((failure as Error).message).toBe(`No saved review matches session ${sessionId}.`);
    expect(loaded).toBe(false);
  });

  test("explains a resume whose launch directory is gone, and stays where it is", async () => {
    const sessionId = "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a";
    const goneCwd = join(createTestDirectory("hunk-resume-gone-"), "removed");
    const cwdBefore = process.cwd();

    const failure = await prepareStartupPlan(["bun", "hunk", "resume", sessionId], {
      readResumeStateImpl: () => ({
        formatVersion: 1,
        sessionId,
        pid: 4242,
        savedAt: "",
        cwd: goneCwd,
        input: { kind: "vcs", staged: false, options: {} },
      }),
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HunkUserError);
    expect((failure as Error).message).toContain("is no longer available");
    expect(process.cwd()).toBe(cwdBefore);
  });

  test("refuses a resume id that is not a session id without reading any state", async () => {
    let read = false;

    const failure = await prepareStartupPlan(["bun", "hunk", "resume", "../../etc/passwd"], {
      readResumeStateImpl: () => {
        read = true;
        return undefined;
      },
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HunkUserError);
    expect((failure as Error).message).toContain("expects the session id of a saved review");
    expect(read).toBe(false);
  });

  test("refuses an extension command that delegates to a resume", async () => {
    const invocation = {
      kind: "extension-cli" as const,
      commandName: "tools",
      args: [],
      extensionPaths: ["/tools.ts"],
      extensionsEnabled: true,
    };
    const extensions = createEmptyExtensionLoadResult();
    extensions.registry.extensions.push({ id: "tools", sourcePath: "/tools.ts", origin: "flag" });
    extensions.registry.cliCommands.push({
      extensionId: "tools",
      command: { name: "tools", summary: "Tools" },
      handler: () => ({
        kind: "delegate",
        argv: ["resume", "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a"],
      }),
    });
    let read = false;

    await expect(
      prepareStartupPlan(["bun", "hunk", "tools"], {
        parseCliImpl: async (argv) =>
          argv.includes("resume")
            ? { kind: "resume", sessionId: "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a" }
            : invocation,
        readResumeStateImpl: () => {
          read = true;
          return undefined;
        },
        resolveExtensionCliBootstrapImpl: async ({ baseVcsCatalog }) => ({
          configured: {
            extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
          },
          extensions,
          commands: resolveExtensionCliCommands(extensions.registry),
          collisionIssues: [],
          discoveryCatalog: baseVcsCatalog,
        }),
      }),
    ).rejects.toThrow("cannot delegate to `hunk resume`");
    expect(read).toBe(false);
  });

  test("rejects watch mode before affected Bun runtimes can deadlock", async () => {
    const cliInput: CliInput = {
      kind: "vcs",
      staged: false,
      options: { watch: true },
    };
    let loaded = false;
    let opened = false;

    await expect(
      prepareStartupPlan(["bun", "hunk", "diff", "--watch"], {
        bunVersion: "1.3.10",
        parseCliImpl: async () => cliInput as ParsedCliInput,
        resolveRuntimeCliInputImpl: (input) => input,
        resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
        loadAppBootstrapImpl: async (input) => {
          loaded = true;
          return createBootstrap(input);
        },
        openControllingTerminalImpl: () => {
          opened = true;
          return { stdin: {} as never, close: () => {} };
        },
        stdinIsTTY: false,
        stdoutIsTTY: true,
      }),
    ).rejects.toThrow("can deadlock while closing filesystem watchers");
    expect(loaded).toBe(false);
    expect(opened).toBe(false);
  });

  test("rejects watch mode for stdin-backed patch inputs", async () => {
    const cliInput: CliInput = {
      kind: "patch",
      file: "-",
      options: {
        watch: true,
      },
    };

    await expect(
      prepareStartupPlan(["bun", "hunk", "patch", "-", "--watch"], {
        parseCliImpl: async () => cliInput as ParsedCliInput,
        resolveRuntimeCliInputImpl: (input) => input,
        resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
        stdoutIsTTY: true,
      }),
    ).rejects.toBeInstanceOf(HunkUserError);
  });

  test("rejects watch mode when stdout is not a terminal", async () => {
    const cliInput: CliInput = {
      kind: "vcs",
      staged: false,
      options: { watch: true },
    };
    let loaded = false;

    await expect(
      prepareStartupPlan(["bun", "hunk", "diff", "--watch"], {
        parseCliImpl: async () => cliInput as ParsedCliInput,
        resolveRuntimeCliInputImpl: (input) => input,
        resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
        loadAppBootstrapImpl: async (input) => {
          loaded = true;
          return createBootstrap(input);
        },
        stdinIsTTY: true,
        stdoutIsTTY: false,
      }),
    ).rejects.toThrow("`--watch` requires an interactive output terminal");
    expect(loaded).toBe(false);
  });

  test("opens the controlling terminal for any app startup with piped stdin", async () => {
    const cliInput: CliInput = {
      kind: "vcs",
      staged: false,
      options: {
        theme: "github-dark-default",
      },
    };
    const controllingTerminal = { stdin: {} as never, close: () => {} };
    let opened = 0;

    const plan = await prepareStartupPlan(
      ["bun", "hunk", "diff", "--theme", "github-dark-default"],
      {
        parseCliImpl: async () => cliInput as ParsedCliInput,
        resolveRuntimeCliInputImpl: (input) => input,
        resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
        loadAppBootstrapImpl: async (input) => createBootstrap(input),
        openControllingTerminalImpl: () => {
          opened += 1;
          return controllingTerminal;
        },
        stdinIsTTY: false,
        stdoutIsTTY: true,
      },
    );

    expect(plan).toMatchObject({
      kind: "app",
      cliInput,
      controllingTerminal,
    });
    expect(opened).toBe(1);
  });

  test("detects auto theme through the controlling terminal before app startup", async () => {
    const cliInput: CliInput = {
      kind: "patch",
      file: "-",
      options: {
        theme: "auto",
        pager: true,
      },
    };
    const controllingTerminal = { stdin: {} as never, close: () => {} };
    let opened = 0;

    const plan = await prepareStartupPlan(["bun", "hunk", "patch", "-", "--theme", "auto"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
      loadAppBootstrapImpl: async (input) => createBootstrap(input),
      openControllingTerminalImpl: () => {
        opened += 1;
        return controllingTerminal;
      },
      detectTerminalColorsImpl: async ({ input }) => {
        expect(input).toBe(controllingTerminal.stdin);
        return { background: "#101010", palette: [] };
      },
      stdinIsTTY: false,
      stdoutIsTTY: true,
      stdout: { write: () => true } as never,
    });

    expect(plan).toMatchObject({
      kind: "app",
      controllingTerminal,
      bootstrap: { initialThemeMode: "dark" },
      initialization: { theme: { initialThemeMode: "dark" } },
    });
    expect(getDetectedTerminalColors()).toEqual({ background: "#101010", palette: [] });
    expect(opened).toBe(1);
    setDetectedTerminalColors(undefined);
  });

  test("probes the terminal only for the custom theme that is based on it", async () => {
    const customThemes = [
      { id: "mine", base: "terminal" },
      { id: "ocean", base: "nord" },
    ];
    let probes = 0;

    try {
      for (const [theme, expectedProbes] of [
        ["ocean", 0],
        ["mine", 1],
      ] as const) {
        const cliInput: CliInput = { kind: "patch", file: "-", options: { theme, pager: true } };
        await prepareStartupPlan(["bun", "hunk", "patch", "-", "--theme", theme], {
          parseCliImpl: async () => cliInput as ParsedCliInput,
          resolveRuntimeCliInputImpl: (input) => input,
          resolveConfiguredCliInputImpl: (input) => ({
            ...createTestConfigResolution(input),
            customThemes,
          }),
          loadAppBootstrapImpl: async (input) => createBootstrap(input),
          openControllingTerminalImpl: () => ({ stdin: {} as never, close: () => {} }),
          detectTerminalColorsImpl: async () => {
            probes += 1;
            return { background: "#f2eada", palette: [] };
          },
          stdinIsTTY: false,
          stdoutIsTTY: true,
          stdout: { write: () => true } as never,
        });
        expect(probes).toBe(expectedProbes);
      }
      expect(getDetectedTerminalColors()).toEqual({ background: "#f2eada", palette: [] });
    } finally {
      setDetectedTerminalColors(undefined);
    }
  });

  test("inherits an embedded renderer theme mode without querying the shared terminal", async () => {
    const cliInput: CliInput = {
      kind: "show",
      ref: "opaque:id",
      options: { theme: "auto" },
    };
    let detected = 0;

    const plan = await prepareStartupPlan(["bun", "hunk", "show", "opaque:id"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
      loadAppBootstrapImpl: async (input) => createBootstrap(input),
      detectTerminalColorsImpl: async () => {
        detected += 1;
        return { background: "#ffffff", palette: [] };
      },
      stdinIsTTY: true,
      stdoutIsTTY: true,
      terminalThemeMode: "dark",
    });

    expect(plan).toMatchObject({
      kind: "app",
      bootstrap: { initialThemeMode: "dark" },
      initialization: { theme: { initialThemeMode: "dark" } },
    });
    expect(detected).toBe(0);
  });

  test.each([
    { args: ["--theme", "auto"], stdoutIsTTY: true, probes: 1, themeMode: "light" },
    { args: ["--theme", "mine"], stdoutIsTTY: true, probes: 1, themeMode: "light" },
    { args: ["--theme", "nord"], stdoutIsTTY: true, probes: 0, themeMode: undefined },
    { args: ["--theme", "auto"], stdoutIsTTY: false, probes: 0, themeMode: undefined },
  ])(
    "gives history the terminal theme mode only when needed: $args, terminal output $stdoutIsTTY",
    async ({ args, stdoutIsTTY, probes, themeMode }) => {
      const cwd = createTestHistoryRepository();
      const configDirectory = join(cwd, "config-home", "hunk");
      mkdirSync(configDirectory, { recursive: true });
      writeFileSync(join(configDirectory, "config.toml"), '[themes.mine]\nbase = "terminal"\n');
      let detected = 0;

      const plan = await prepareStartupPlan(["bun", "hunk", "log", "--no-extensions", ...args], {
        cwd,
        env: { ...process.env, XDG_CONFIG_HOME: join(cwd, "config-home") },
        detectTerminalColorsImpl: async () => {
          detected += 1;
          return { background: "#ffffff", palette: [] };
        },
        stdinIsTTY: true,
        stdoutIsTTY,
      });

      if (plan.kind !== "history-interactive" && plan.kind !== "history-static") {
        throw new Error(`Unexpected startup plan: ${plan.kind}`);
      }
      try {
        expect(plan.kind).toBe(stdoutIsTTY ? "history-interactive" : "history-static");
        expect(detected).toBe(probes);
        expect(plan.bootstrap.initialization.theme.initialThemeMode).toBe(themeMode);
        expect(getDetectedTerminalColors()?.background).toBe(probes ? "#ffffff" : undefined);
      } finally {
        setDetectedTerminalColors(undefined);
        await plan.bootstrap.close();
        await plan.bootstrap.extensionSession.shutdown();
      }
    },
  );

  test("opens the controlling terminal for piped patch startup", async () => {
    const cliInput: CliInput = {
      kind: "patch",
      file: "-",
      options: {
        mode: "auto",
        pager: true,
      },
    };
    const controllingTerminal = {
      stdin: {} as never,
      stdout: {} as never,
      close: () => {},
    };
    let opened = 0;

    const plan = await prepareStartupPlan(["bun", "hunk", "patch", "-"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
      loadAppBootstrapImpl: async (input) => createBootstrap(input),
      usesPipedPatchInputImpl: (input) => {
        expect(input).toBe(cliInput);
        return true;
      },
      openControllingTerminalImpl: () => {
        opened += 1;
        return controllingTerminal;
      },
      detectTerminalColorsImpl: async () => null,
      stdoutIsTTY: true,
    });

    expect(plan).toMatchObject({
      kind: "app",
      cliInput,
      controllingTerminal,
    });
    expect(opened).toBe(1);
  });

  test("does not open a controlling terminal for static output", async () => {
    const cliInput: CliInput = {
      kind: "patch",
      file: "-",
      text: "diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n",
      options: {},
    };
    let opened = 0;

    const plan = await prepareStartupPlan(["bun", "hunk", "patch", "-"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
      loadAppBootstrapImpl: async (input) => createBootstrap(input),
      usesPipedPatchInputImpl: () => true,
      openControllingTerminalImpl: () => {
        opened += 1;
        return { stdin: {} as never, close: () => {} };
      },
      stdinIsTTY: false,
      stdoutIsTTY: false,
    });

    expect(plan.kind).toBe("static-diff");
    expect(opened).toBe(0);
  });

  test("loads extensions before the changeset and attaches them to the bootstrap", async () => {
    const cliInput: CliInput = {
      kind: "patch",
      file: "-",
      options: { extensionPaths: ["./dev-extension.ts"] },
    };
    const extensionResult = {
      ...createEmptyExtensionLoadResult(),
      issues: [
        {
          extensionId: "broken",
          path: "/tmp/broken.ts",
          origin: "flag" as const,
          message: "boom",
        },
      ],
    };
    const order: string[] = [];

    const plan = await prepareStartupPlan(["bun", "hunk", "patch", "-"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) =>
        createTestConfigResolution(input, {
          extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
        }),
      loadStartupExtensionsImpl: async (options) => {
        order.push("extensions");
        expect(options.cliExtensionPaths).toEqual(["./dev-extension.ts"]);
        expect(options.extensions.enabled).toBe(true);
        return extensionResult;
      },
      loadAppBootstrapImpl: async (input) => {
        order.push("bootstrap");
        return createBootstrap(input);
      },
      usesPipedPatchInputImpl: () => false,
      stdoutIsTTY: true,
    });

    expect(order).toEqual(["extensions", "bootstrap"]);
    expect(plan.kind).toBe("app");
    if (plan.kind !== "app") {
      throw new Error("Expected app startup plan.");
    }

    expect(plan.bootstrap.extensions).toBe(extensionResult);
    // Load failures reach the user through the existing startup notice channel.
    expect(plan.bootstrap.startupNotices).toEqual([
      { key: "extension:/tmp/broken.ts", message: "Extension broken failed to load • boom" },
    ]);
  });

  test("merges extension themes behind config themes and reports the collisions", async () => {
    const cliInput: CliInput = { kind: "patch", file: "-", options: { theme: "ocean" } };
    const extensionResult = createEmptyExtensionLoadResult();
    extensionResult.registry.themes.push(
      { extensionId: "pack", theme: { id: "ocean", accent: "#654321" } },
      { extensionId: "pack", theme: { id: "sunset", accent: "#abcdef" } },
      { extensionId: "pack", theme: { id: "Bad Id" } },
    );
    let bootstrapOptions: { customThemes?: readonly NamedCustomThemeConfig[] } | undefined;

    const plan = await prepareStartupPlan(["bun", "hunk", "patch", "-"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) =>
        createTestConfigResolution(input, {
          customThemes: [{ id: "ocean", accent: "#123456" }],
          extensions: { enabled: true, paths: [], repoPaths: [], extensionConfigs: {} },
        }),
      loadStartupExtensionsImpl: async () => extensionResult,
      loadAppBootstrapImpl: async (input, options) => {
        bootstrapOptions = options;
        return createBootstrap(input);
      },
      usesPipedPatchInputImpl: () => false,
      stdoutIsTTY: true,
    });

    // Config themes keep their id; extension themes fill the ids that are still free.
    expect(bootstrapOptions?.customThemes).toEqual([
      { id: "ocean", accent: "#123456" },
      { id: "sunset", accent: "#abcdef" },
    ]);
    expect(plan.kind).toBe("app");
    if (plan.kind !== "app") {
      throw new Error("Expected app startup plan.");
    }

    expect(plan.bootstrap.startupNotices?.map((notice) => notice.message)).toEqual([
      'Skipped theme "ocean" from extension pack • config already defines it',
      'Skipped theme "Bad Id" from extension pack • theme ids must be lowercase words separated by - or _',
    ]);
  });

  test("skips extension loading entirely when config disables it", async () => {
    const cliInput: CliInput = { kind: "patch", file: "-", options: { extensions: false } };
    let requestedExtensions: boolean | undefined;

    await prepareStartupPlan(["bun", "hunk", "patch", "-", "--no-extensions"], {
      parseCliImpl: async () => cliInput as ParsedCliInput,
      resolveRuntimeCliInputImpl: (input) => input,
      resolveConfiguredCliInputImpl: (input) => createTestConfigResolution(input),
      loadStartupExtensionsImpl: async (options) => {
        requestedExtensions = options.extensions.enabled;
        return createEmptyExtensionLoadResult();
      },
      loadAppBootstrapImpl: async (input) => createBootstrap(input),
      usesPipedPatchInputImpl: () => false,
    });

    expect(requestedExtensions).toBe(false);
  });
});
