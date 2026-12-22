import { afterEach, describe, expect, test } from "bun:test";
import { startBunChildrenFromProcessEnv } from "./spawnEnvironment";

const PROBE_ENV = "HUNK_TEST_SPAWN_ENVIRONMENT_PROBE";
// The test runtime prints one variable, so the probe runs the same on every platform.
const printVariable = (name: string) => [
  process.execPath,
  "-e",
  `process.stdout.write(process.env[${JSON.stringify(name)}] ?? "absent")`,
];

let restoreSpawn: (() => void) | undefined;
const savedProbe = process.env[PROBE_ENV];

afterEach(() => {
  restoreSpawn?.();
  restoreSpawn = undefined;
  if (savedProbe === undefined) delete process.env[PROBE_ENV];
  else process.env[PROBE_ENV] = savedProbe;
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
