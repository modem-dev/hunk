import { describe, expect, test } from "bun:test";
import * as reactJsxDevRuntime from "react/jsx-dev-runtime";
import { jsx, jsxs } from "react/jsx-runtime";
import {
  Fragment,
  installJsxDevRuntimeFallback,
  jsxDEV,
  productionJsxDEV,
} from "./reactJsxDevRuntime";

/** Reduce one element to the fields both JSX runtimes agree on. */
function describeTestElement(element: unknown) {
  const { type, key, props } = element as { type: unknown; key: unknown; props: unknown };
  return { type, key, props };
}

/** Stand in for any component an extension or OpenTUI passes to the factory. */
function TestRow() {
  return null;
}

describe("productionJsxDEV", () => {
  test("creates the element the production runtime creates for one child", () => {
    // Development React adds a warning getter to keyed props, so each call gets its own object.
    const createProps = () => ({ id: "row", children: "text" });

    expect(
      describeTestElement(
        productionJsxDEV(TestRow, createProps(), "key-1", false, undefined, undefined),
      ),
    ).toEqual(describeTestElement(jsx(TestRow, createProps(), "key-1")));
  });

  test("creates the element the production runtime creates for static children", () => {
    const props = { children: ["first", "second"] };

    expect(
      describeTestElement(productionJsxDEV(Fragment, props, undefined, true, undefined, undefined)),
    ).toEqual(describeTestElement(jsxs(Fragment, props)));
  });
});

describe("jsxDEV", () => {
  test("forwards React's own development factory when React provides one", () => {
    expect(jsxDEV).toBe(reactJsxDevRuntime.jsxDEV);
  });
});

describe("installJsxDevRuntimeFallback", () => {
  test("fills the export production React leaves undefined", () => {
    const runtime: { jsxDEV?: unknown } = { jsxDEV: undefined };

    installJsxDevRuntimeFallback(runtime);

    expect(runtime.jsxDEV).toBe(productionJsxDEV);
  });

  test("keeps an existing development factory", () => {
    const developmentJsxDEV = () => null;
    const runtime: { jsxDEV?: unknown } = { jsxDEV: developmentJsxDEV };

    installJsxDevRuntimeFallback(runtime);

    expect(runtime.jsxDEV).toBe(developmentJsxDEV);
  });

  test("leaves development React's module untouched by default", () => {
    installJsxDevRuntimeFallback();

    expect(jsxDEV).toBe(reactJsxDevRuntime.jsxDEV);
    expect(reactJsxDevRuntime.jsxDEV).not.toBe(productionJsxDEV);
  });
});
