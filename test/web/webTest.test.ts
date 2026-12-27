import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

const WEB_TEST_DIR = import.meta.dir;

/** Return the value bindings a module imports from `@playwright/test`, ignoring type imports. */
function playwrightValueImports(source: string) {
  const bindings: string[] = [];
  for (const match of source.matchAll(
    /^import\s+(type\s+)?\{([^}]*)\}\s+from\s+"@playwright\/test";/gm,
  )) {
    if (match[1]) continue;
    for (const binding of match[2]!.split(",")) {
      const name = binding.trim();
      if (name && !name.startsWith("type ")) bindings.push(name);
    }
  }

  return bindings;
}

describe("browser review suites", () => {
  test("import test and expect from webTest so coverage runs measure every page", () => {
    const suites = readdirSync(WEB_TEST_DIR).filter((name) => name.endsWith(".e2e.ts"));
    expect(suites.length).toBeGreaterThan(0);

    const offenders = suites.filter(
      (name) => playwrightValueImports(readFileSync(join(WEB_TEST_DIR, name), "utf8")).length > 0,
    );
    expect(offenders).toEqual([]);
  });

  test("recognizes value imports but not type-only imports", () => {
    expect(
      playwrightValueImports('import { expect, test, type Page } from "@playwright/test";'),
    ).toEqual(["expect", "test"]);
    expect(playwrightValueImports('import type { Page } from "@playwright/test";')).toEqual([]);
    expect(playwrightValueImports('import { type Page } from "@playwright/test";')).toEqual([]);
  });
});
