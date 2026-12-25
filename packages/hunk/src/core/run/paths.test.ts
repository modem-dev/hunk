import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  BUNDLED_SKILL_NAMES,
  resolveBundledSkillName,
  resolveBundledSkillPath,
  resolveCanonicalPath,
  resolveGlobalConfigPath,
  resolveAppStatePath,
  resolveGlobalExtensionsDir,
  resolveInstalledExtensionsRoot,
  resolveLegacyGlobalExtensionsDir,
  resolveLegacyInstalledExtensionsRoot,
} from "./paths";

function createTempRoot(prefix: string) {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("paths", () => {
  test("resolves XDG config, state, and data paths", () => {
    const env = {
      XDG_CONFIG_HOME: join(tmpdir(), "xdg-config"),
      XDG_STATE_HOME: join(tmpdir(), "xdg-state"),
      XDG_DATA_HOME: join(tmpdir(), "xdg-data"),
    } as NodeJS.ProcessEnv;

    expect(resolveGlobalConfigPath(env)).toBe(join(tmpdir(), "xdg-config", "hunk", "config.toml"));
    expect(resolveAppStatePath(env)).toBe(join(tmpdir(), "xdg-state", "hunk", "state.json"));
    expect(resolveGlobalExtensionsDir(env)).toBe(join(tmpdir(), "xdg-data", "hunk", "extensions"));
    expect(resolveInstalledExtensionsRoot(env)).toBe(
      join(tmpdir(), "xdg-data", "hunk", "extensions", "installed"),
    );
    expect(resolveLegacyGlobalExtensionsDir(env)).toBe(
      join(tmpdir(), "xdg-config", "hunk", "extensions"),
    );
    expect(resolveLegacyInstalledExtensionsRoot(env)).toBe(
      join(tmpdir(), "xdg-config", "hunk", "extensions", "installed"),
    );
  });

  test("falls back to the home state and data directories", () => {
    const env = { HOME: join(tmpdir(), "home") } as NodeJS.ProcessEnv;

    expect(resolveAppStatePath(env)).toBe(join(env.HOME!, ".local", "state", "hunk", "state.json"));
    expect(resolveGlobalExtensionsDir(env)).toBe(
      join(env.HOME!, ".local", "share", "hunk", "extensions"),
    );
    expect(resolveLegacyGlobalExtensionsDir(env)).toBe(
      join(env.HOME!, ".config", "hunk", "extensions"),
    );
  });

  test("falls back to the platform home when XDG_DATA_HOME is relative or empty", () => {
    const home = join(tmpdir(), "windows-profile");
    for (const dataHome of [join("relative", "data"), ""]) {
      const env = { USERPROFILE: home, XDG_DATA_HOME: dataHome } as NodeJS.ProcessEnv;

      expect(resolveGlobalExtensionsDir(env)).toBe(
        join(home, ".local", "share", "hunk", "extensions"),
      );
    }
  });

  test("keeps the config location when no data directory can be resolved", () => {
    const env = { XDG_CONFIG_HOME: join(tmpdir(), "xdg-config") } as NodeJS.ProcessEnv;

    expect(resolveGlobalExtensionsDir(env)).toBeUndefined();
    expect(resolveLegacyGlobalExtensionsDir(env)).toBe(
      join(tmpdir(), "xdg-config", "hunk", "extensions"),
    );
    expect(resolveLegacyGlobalExtensionsDir({})).toBeUndefined();
  });

  test("reports no legacy extensions location when it is the current one", () => {
    const root = createTempRoot("hunk-extension-roots-");

    try {
      const env = {
        XDG_CONFIG_HOME: join(root, "config"),
        XDG_DATA_HOME: join(root, "data"),
      } as NodeJS.ProcessEnv;
      expect(
        resolveLegacyGlobalExtensionsDir({ ...env, XDG_DATA_HOME: env.XDG_CONFIG_HOME }),
      ).toBeUndefined();

      const legacyDir = join(root, "config", "hunk", "extensions");
      mkdirSync(legacyDir, { recursive: true });
      mkdirSync(join(root, "data", "hunk"), { recursive: true });
      // Junctions need no elevated privileges on Windows; other platforms ignore the type.
      symlinkSync(legacyDir, join(root, "data", "hunk", "extensions"), "junction");

      expect(resolveLegacyGlobalExtensionsDir(env)).toBeUndefined();
      expect(resolveLegacyInstalledExtensionsRoot(env)).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("ignores a relative XDG_STATE_HOME", () => {
    const env = {
      HOME: join(tmpdir(), "home"),
      XDG_STATE_HOME: join("relative", "state"),
    } as NodeJS.ProcessEnv;

    expect(resolveAppStatePath(env)).toBe(join(env.HOME!, ".local", "state", "hunk", "state.json"));
  });

  test("falls back to HOME for config and state paths", () => {
    const env = { HOME: join("/tmp", "home") } as NodeJS.ProcessEnv;

    expect(resolveGlobalConfigPath(env)).toBe(
      join("/tmp", "home", ".config", "hunk", "config.toml"),
    );
    expect(resolveAppStatePath(env)).toBe(
      join("/tmp", "home", ".local", "state", "hunk", "state.json"),
    );
  });

  test("falls back to USERPROFILE when HOME is unavailable", () => {
    const env = { USERPROFILE: join("/tmp", "windows-profile") } as NodeJS.ProcessEnv;

    expect(resolveGlobalConfigPath(env)).toBe(
      join("/tmp", "windows-profile", ".config", "hunk", "config.toml"),
    );
    expect(resolveAppStatePath(env)).toBe(
      join("/tmp", "windows-profile", ".local", "state", "hunk", "state.json"),
    );
  });

  test("locates the bundled Hunk review skill from source by default", () => {
    const resolvedPath = resolveBundledSkillPath(undefined, [import.meta.dir]);

    expect(resolvedPath).toEndWith(join("skills", "hunk-review", "SKILL.md"));
  });

  test("locates every bundled skill from source by name", () => {
    for (const skillName of BUNDLED_SKILL_NAMES) {
      expect(resolveBundledSkillPath(skillName, [import.meta.dir])).toEndWith(
        join("skills", skillName, "SKILL.md"),
      );
    }
  });

  test("resolves bundled skill names and their short aliases", () => {
    expect(resolveBundledSkillName("hunk-extensions")).toBe("hunk-extensions");
    expect(resolveBundledSkillName("extensions")).toBe("hunk-extensions");
    expect(resolveBundledSkillName(" Review ")).toBe("hunk-review");
    expect(resolveBundledSkillName("launch-video")).toBeUndefined();
    expect(resolveBundledSkillName("")).toBeUndefined();
  });

  test("names the missing skill when one cannot be located", () => {
    const tempRoot = createTempRoot("hunk-skill-missing-");

    try {
      expect(() => resolveBundledSkillPath("hunk-extensions", [tempRoot])).toThrow(
        "Could not locate the bundled Hunk hunk-extensions skill.",
      );
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("locates a bundled skill through a nested hunkdiff package", () => {
    const tempRoot = createTempRoot("hunk-skill-path-");

    try {
      const nestedPackageRoot = join(tempRoot, "node_modules", "hunkdiff");
      const skillPath = join(nestedPackageRoot, "skills", "hunk-review", "SKILL.md");
      const fakeBinary = join(tempRoot, "node_modules", "hunkdiff-linux-x64", "bin", "hunk");

      mkdirSync(dirname(skillPath), { recursive: true });
      mkdirSync(dirname(fakeBinary), { recursive: true });
      writeFileSync(skillPath, "# skill\n");
      writeFileSync(fakeBinary, "binary\n");

      expect(resolveBundledSkillPath("hunk-review", [fakeBinary])).toBe(skillPath);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("prefers a staged skill beside the binary over a generic one further up", () => {
    const tempRoot = createTempRoot("hunk-skill-proximity-");

    try {
      // A source install stages its skills under `hunkdiff/` beside the executable, so a
      // reviewer with their own `skills/` directory anywhere above the bin directory must
      // not shadow it. Exhausting the generic shape to the filesystem root first did.
      const installDir = join(tempRoot, ".local", "bin");
      const installedSkill = join(installDir, "hunkdiff", "skills", "hunk-review", "SKILL.md");
      const unrelatedSkill = join(tempRoot, "skills", "hunk-review", "SKILL.md");
      const fakeBinary = join(installDir, "hunk");

      mkdirSync(dirname(installedSkill), { recursive: true });
      mkdirSync(dirname(unrelatedSkill), { recursive: true });
      writeFileSync(installedSkill, "# installed\n");
      writeFileSync(unrelatedSkill, "# unrelated\n");
      writeFileSync(fakeBinary, "binary\n");

      expect(resolveBundledSkillPath("hunk-review", [fakeBinary])).toBe(installedSkill);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("prefers Hunk's staging tree over generic skills and a nested package", () => {
    const tempRoot = createTempRoot("hunk-skill-specificity-");

    try {
      // All three shapes at one ancestor: the source install's namespaced copy wins.
      const installedSkill = join(tempRoot, "hunkdiff", "skills", "hunk-review", "SKILL.md");
      const staleGenericSkill = join(tempRoot, "skills", "hunk-review", "SKILL.md");
      const staleNestedSkill = join(
        tempRoot,
        "node_modules",
        "hunkdiff",
        "skills",
        "hunk-review",
        "SKILL.md",
      );
      const fakeBinary = join(tempRoot, "hunk");

      for (const skill of [installedSkill, staleGenericSkill, staleNestedSkill]) {
        mkdirSync(dirname(skill), { recursive: true });
      }
      writeFileSync(installedSkill, "# installed\n");
      writeFileSync(staleGenericSkill, "# stale generic\n");
      writeFileSync(staleNestedSkill, "# stale nested\n");
      writeFileSync(fakeBinary, "binary\n");

      expect(resolveBundledSkillPath("hunk-review", [fakeBinary])).toBe(installedSkill);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("prefers a prebuilt artifact's own skills over a stale nested package", () => {
    const tempRoot = createTempRoot("hunk-skill-prebuilt-");

    try {
      // A prebuilt release artifact ships `skills/` beside the binary with no `hunkdiff/`
      // wrapper (see `stagePrebuiltArtifact`), so the shape that protects it from a stale
      // `node_modules/hunkdiff` is `skills` ranking above `node_modules/hunkdiff/skills`.
      // Deliberately omits `hunkdiff/` so only that pair decides the result: the
      // source-install case above passes either way and cannot pin this ordering.
      const shippedSkill = join(tempRoot, "skills", "hunk-review", "SKILL.md");
      const staleNestedSkill = join(
        tempRoot,
        "node_modules",
        "hunkdiff",
        "skills",
        "hunk-review",
        "SKILL.md",
      );
      const fakeBinary = join(tempRoot, "hunk");

      for (const skill of [shippedSkill, staleNestedSkill]) {
        mkdirSync(dirname(skill), { recursive: true });
      }
      writeFileSync(shippedSkill, "# shipped\n");
      writeFileSync(staleNestedSkill, "# stale\n");
      writeFileSync(fakeBinary, "binary\n");

      expect(resolveBundledSkillPath("hunk-review", [fakeBinary])).toBe(shippedSkill);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("canonicalizes two spellings of one directory to the same path", () => {
    // Canonicalize with the same resolver the code under test uses: plain
    // realpathSync leaves Windows 8.3 short names (RUNNER~1) in place, which
    // would make the expected values non-canonical on Windows runners.
    const tempRoot = resolveCanonicalPath(createTempRoot("hunk-canonical-path-"));

    try {
      const target = join(tempRoot, "target");
      const link = join(tempRoot, "link");
      mkdirSync(target, { recursive: true });

      try {
        symlinkSync(target, link, "dir");
      } catch {
        // Some Windows environments cannot create symlinks without elevated privileges.
        return;
      }

      // The mismatch this guards against: `resolve` keeps whichever spelling it
      // was handed, so two layers can "resolve" the same directory and disagree.
      expect(resolveCanonicalPath(link)).toBe(target);
      expect(resolveCanonicalPath(join(link, "nested", "missing.txt"))).toBe(
        join(target, "nested", "missing.txt"),
      );
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
