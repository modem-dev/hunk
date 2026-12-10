import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { PROGRAM_RESUME_TOKEN_ENV } from "./programResume";
import { startBunChildrenFromProcessEnv } from "./spawnEnvironment";

const PROBE_ENV = "HUNK_TEST_SPAWN_ENVIRONMENT_PROBE";
// The test runtime prints one variable, so the probe runs the same on every platform.
const printVariable = (name: string) => [
  process.execPath,
  "-e",
  `process.stdout.write(process.env[${JSON.stringify(name)}] ?? "absent")`,
];

let restoreSpawn: (() => void) | undefined;
const touchedEnv = [PROBE_ENV, PROGRAM_RESUME_TOKEN_ENV];
const savedEnv = new Map(touchedEnv.map((name) => [name, process.env[name]] as const));

afterEach(() => {
  restoreSpawn?.();
  restoreSpawn = undefined;
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** Read one variable as a `Bun.spawn` child sees it. */
async function readInBunSpawnChild(name: string, options: Record<string, unknown> = {}) {
  const child = Bun.spawn(printVariable(name), { stdout: "pipe", stderr: "ignore", ...options });
  return await new Response(child.stdout as ReadableStream).text();
}

/** Read one variable as a `Bun.spawnSync` child sees it. */
function readInBunSpawnSyncChild(name: string, options: Record<string, unknown> = {}) {
  return Bun.spawnSync(printVariable(name), { stderr: "ignore", ...options }).stdout.toString();
}

describe("startBunChildrenFromProcessEnv", () => {
  test("gives Bun children the current process.env when they name no env", async () => {
    restoreSpawn = startBunChildrenFromProcessEnv();
    process.env[PROBE_ENV] = "set-after-launch";

    expect(readInBunSpawnSyncChild(PROBE_ENV)).toBe("set-after-launch");
    expect(await readInBunSpawnChild(PROBE_ENV)).toBe("set-after-launch");

    delete process.env[PROBE_ENV];

    expect(readInBunSpawnSyncChild(PROBE_ENV)).toBe("absent");
    expect(readInBunSpawnSyncChild(PROBE_ENV, { env: undefined })).toBe("absent");
    expect(await readInBunSpawnChild(PROBE_ENV)).toBe("absent");
  });

  test("covers the options-object call form", async () => {
    restoreSpawn = startBunChildrenFromProcessEnv();
    process.env[PROBE_ENV] = "object-form";

    const sync = Bun.spawnSync({ cmd: printVariable(PROBE_ENV), stderr: "ignore" });
    const child = Bun.spawn({ cmd: printVariable(PROBE_ENV), stdout: "pipe", stderr: "ignore" });

    expect(sync.stdout.toString()).toBe("object-form");
    expect(await new Response(child.stdout).text()).toBe("object-form");
  });

  test("leaves an environment the caller named exactly as passed", async () => {
    restoreSpawn = startBunChildrenFromProcessEnv();
    process.env[PROBE_ENV] = "from-process";
    const env = { ...process.env, [PROBE_ENV]: "from-caller" };

    expect(readInBunSpawnSyncChild(PROBE_ENV, { env })).toBe("from-caller");
    expect(await readInBunSpawnChild(PROBE_ENV, { env })).toBe("from-caller");
  });

  test("restores the runtime's own entry points", () => {
    const { spawn, spawnSync: bunSpawnSync } = Bun;
    const restore = startBunChildrenFromProcessEnv();

    expect(Bun.spawn).not.toBe(spawn);
    restore();

    expect(Bun.spawn).toBe(spawn);
    expect(Bun.spawnSync).toBe(bunSpawnSync);
  });
});

describe("program resume token and child processes", () => {
  test("no child of a process launched with the token inherits it", () => {
    // The token has to be in the environment the process is launched with: that launch
    // environment, not `process.env`, is what `Bun.spawn` hands a child by default. So this runs
    // the entrypoint's two steps in a process started with the token and asks its children.
    const probe = JSON.stringify(printVariable(PROGRAM_RESUME_TOKEN_ENV));
    const script = `
      import { spawnSync } from "node:child_process";
      import { takeProgramResumeToken } from ${JSON.stringify(join(import.meta.dir, "programResume.ts"))};
      import { startBunChildrenFromProcessEnv } from ${JSON.stringify(join(import.meta.dir, "spawnEnvironment.ts"))};

      const token = takeProgramResumeToken();
      if (token) startBunChildrenFromProcessEnv();

      const probe = ${probe};
      const asyncChild = Bun.spawn(probe, { stdout: "pipe", stderr: "ignore" });
      process.stdout.write(JSON.stringify({
        token,
        ownEnv: process.env.${PROGRAM_RESUME_TOKEN_ENV} ?? "absent",
        bunSpawnSync: Bun.spawnSync(probe, { stderr: "ignore" }).stdout.toString(),
        bunSpawnSyncNoEnv: Bun.spawnSync(probe, { env: undefined, stderr: "ignore" }).stdout.toString(),
        bunSpawnSyncDerivedEnv: Bun.spawnSync(probe, {
          env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
          stderr: "ignore",
        }).stdout.toString(),
        bunSpawn: await new Response(asyncChild.stdout).text(),
        nodeSpawnSync: spawnSync(probe[0], probe.slice(1)).stdout.toString(),
      }));
    `;

    const launched = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, [PROGRAM_RESUME_TOKEN_ENV]: "token-that-must-not-leak" },
      stderr: "pipe",
    });

    expect(launched.stderr.toString()).toBe("");
    expect(JSON.parse(launched.stdout.toString())).toEqual({
      token: "token-that-must-not-leak",
      ownEnv: "absent",
      bunSpawnSync: "absent",
      bunSpawnSyncNoEnv: "absent",
      bunSpawnSyncDerivedEnv: "absent",
      bunSpawn: "absent",
      nodeSpawnSync: "absent",
    });
  });
});
