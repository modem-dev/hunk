#!/usr/bin/env node

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function bundledSkillPath() {
  return path.join(__dirname, "..", "skills", "hunk-review", "SKILL.md");
}

function ensureExecutable(target) {
  if (process.platform === "win32") {
    return;
  }

  try {
    const mode = fs.statSync(target).mode & 0o777;
    if ((mode & 0o111) !== 0) {
      return;
    }
    fs.chmodSync(target, mode | 0o755);
  } catch {
    // Let spawn surface the real error if chmod is not possible.
  }
}

/** Reports whether a terminal controls this process and so signals its whole foreground group. */
function hasControllingTerminal() {
  if (process.platform === "win32") {
    return true;
  }

  try {
    fs.closeSync(fs.openSync("/dev/tty", "r"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps this wrapper alive through stop signals and passes on the ones the target would miss.
 * Returns a function that restores the default signal handling.
 *
 * Hunk treats a repeated signal as "stop now" and abandons its orderly shutdown, so it must not
 * get one twice. A terminal already sends Ctrl+C, Ctrl+\, and its own closing to both processes;
 * those are forwarded only without a terminal. SIGTERM normally names one process, so it always is.
 * On Windows the console reaches both processes, and a terminated wrapper gets no chance to act.
 */
function superviseSignals(getChild) {
  const sentByTerminal = hasControllingTerminal();
  const listeners = new Map();
  const signals =
    process.platform === "win32"
      ? ["SIGINT", "SIGBREAK"]
      : ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];

  for (const signal of signals) {
    const listener = () => {
      if (signal === "SIGTERM" || !sentByTerminal) {
        getChild()?.kill(signal);
      }
    };
    listeners.set(signal, listener);
    process.on(signal, listener);
  }

  return () => {
    for (const [signal, listener] of listeners) {
      process.off(signal, listener);
    }
  };
}

/**
 * Runs a target and exits with its status, or with 128 plus the signal number when a signal ended
 * it. Resolves only when the process could not be created (for example Windows Application Control
 * blocking an unsigned executable), with that error, so the caller can try another runtime.
 */
function run(target, args) {
  ensureExecutable(target);

  return new Promise((resolve) => {
    let child;
    const releaseSignals = superviseSignals(() => child);
    const fail = (error) => {
      releaseSignals();
      resolve(error);
    };

    try {
      child = childProcess.spawn(target, args, { stdio: "inherit", env: process.env });
    } catch (error) {
      // Node reports some creation failures by throwing and others through the error event.
      fail(error);
      return;
    }

    child.on("error", (error) => {
      // A failed kill also lands here; only a child that never started has no pid.
      if (child.pid === undefined) {
        fail(error);
      }
    });
    child.on("exit", (code, signal) => {
      process.exit(code ?? 128 + (os.constants.signals[signal] ?? 0));
    });
  });
}

/** Runs the last available target and reports why when it cannot start. */
async function runOrFail(target, args) {
  const error = await run(target, args);
  console.error(error.message);
  process.exit(1);
}

function hostCandidates() {
  const platformMap = {
    darwin: "darwin",
    linux: "linux",
    win32: "windows",
  };
  const archMap = {
    x64: "x64",
    arm64: "arm64",
  };

  const platform = platformMap[os.platform()] || os.platform();
  const arch = archMap[os.arch()] || os.arch();
  const binary = platform === "windows" ? "hunk.exe" : "hunk";

  if (platform === "darwin") {
    if (arch === "arm64") return [{ packageName: "hunkdiff-darwin-arm64", binary }];
    if (arch === "x64") return [{ packageName: "hunkdiff-darwin-x64", binary }];
  }

  if (platform === "linux") {
    if (arch === "arm64") return [{ packageName: "hunkdiff-linux-arm64", binary }];
    if (arch === "x64") return [{ packageName: "hunkdiff-linux-x64", binary }];
  }

  if (platform === "windows") {
    if (arch === "x64") return [{ packageName: "hunkdiff-windows-x64", binary }];
  }

  return [];
}

function findInstalledBinary(startDir) {
  let current = startDir;

  for (;;) {
    const modulesDir = path.join(current, "node_modules");
    if (fs.existsSync(modulesDir)) {
      for (const candidate of hostCandidates()) {
        const resolved = path.join(modulesDir, candidate.packageName, "bin", candidate.binary);
        if (fs.existsSync(resolved)) {
          return resolved;
        }
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function bundledBunRuntime() {
  try {
    return require.resolve("bun/bin/bun.exe");
  } catch {
    return null;
  }
}

// Exits on Windows ARM64 before bundled Bun starts OpenTUI. Bun disables TinyCC there
// (oven-sh/bun#28055). Callers honor HUNK_BIN_PATH and any installed prebuilt first.
function rejectUnsupportedWindowsArm64Runtime() {
  if (os.platform() !== "win32" || os.arch() !== "arm64") {
    return;
  }

  console.error(
    "hunk: Windows ARM64 is not supported by the current bundled runtime. " +
      "Bun disables TinyCC on this platform, so OpenTUI cannot load. " +
      "Tracking: oven-sh/bun#28055",
  );
  process.exit(1);
}

/** Picks the runtime for this machine and hands the command line to it. */
async function main() {
  const forwardedArgs = process.argv.slice(2);
  if (forwardedArgs.length === 2 && forwardedArgs[0] === "skill" && forwardedArgs[1] === "path") {
    const skillPath = bundledSkillPath();
    if (!fs.existsSync(skillPath)) {
      console.error(`hunk: could not locate the bundled Hunk review skill at ${skillPath}`);
      process.exit(1);
    }

    process.stdout.write(`${skillPath}\n`);
    process.exit(0);
  }

  const overrideBinary = process.env.HUNK_BIN_PATH;
  if (overrideBinary) {
    await runOrFail(overrideBinary, forwardedArgs);
  }

  const scriptDir = path.dirname(fs.realpathSync(__filename));
  const prebuiltBinary = findInstalledBinary(scriptDir);
  const bunBinary = bundledBunRuntime();
  const bunEntrypoint = path.join(__dirname, "..", "dist", "npm", "main.js");

  if (prebuiltBinary) {
    const error = await run(prebuiltBinary, forwardedArgs);
    // Without a bundled Bun runtime there is nothing to fall back to, so surface the real error.
    if (!bunBinary) {
      console.error(error.message);
      process.exit(1);
    }

    console.error(
      `hunk: could not start the prebuilt binary (${error.message}); falling back to the bundled Bun runtime.`,
    );
  }

  rejectUnsupportedWindowsArm64Runtime();

  if (bunBinary) {
    // Bun would otherwise load `.env` and `bunfig.toml` from the repository under review.
    const bunFlags = ["--no-env-file", `--config=${path.join(__dirname, "bunfig.toml")}`];
    await runOrFail(bunBinary, [...bunFlags, bunEntrypoint, ...forwardedArgs]);
  }

  const printablePackages = hostCandidates()
    .map((candidate) => `"${candidate.packageName}"`)
    .join(" or ");
  console.error(
    printablePackages.length > 0
      ? `Failed to locate a matching prebuilt Hunk binary. Try reinstalling hunkdiff or manually installing ${printablePackages}.`
      : `Unsupported platform for prebuilt Hunk binaries: ${os.platform()} ${os.arch()}`,
  );
  process.exit(1);
}

void main();
