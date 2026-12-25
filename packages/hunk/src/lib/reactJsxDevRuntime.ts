/**
 * Keeps `jsxDEV` callable when Hunk bundles React's production build.
 *
 * Shipped bundles select production React (`scripts/build/production-define.ts`), whose
 * `react/jsx-dev-runtime` exports `jsxDEV` as undefined. Code compiled by a development JSX
 * transform still calls it: extensions prebuilt with a bundler's default settings, and
 * `@opentui/react`'s published bundle, whose root error boundary paints an uncaught render error
 * through `jsxDEV`. Both receive a factory that forwards to the production runtime and drops the
 * debug-only source and owner arguments.
 *
 * Under development React, as when running from source or in tests, this module forwards React's
 * own `jsxDEV` and changes nothing.
 */
import * as reactJsxDevRuntime from "react/jsx-dev-runtime";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

type JsxDEV = typeof reactJsxDevRuntime.jsxDEV;

/** Creates one element through the production runtime, ignoring the debug-only arguments. */
export const productionJsxDEV: JsxDEV = (type, props, key, isStatic) =>
  isStatic ? jsxs(type, props, key) : jsx(type, props, key);

/** Forwards React's development factory when it exists, otherwise the production forwarder. */
export const jsxDEV: JsxDEV =
  (reactJsxDevRuntime as { jsxDEV?: JsxDEV }).jsxDEV ?? productionJsxDEV;

export { Fragment };

/**
 * Fills React's missing `jsxDEV` export so `@opentui/react`'s bundled callers reach the forwarder.
 *
 * OpenTUI imports `jsxDEV` from React's CommonJS module, and such an import reads that module's
 * exports object at call time, so assigning the export there reaches code Hunk cannot rewrite.
 * An ESM namespace is read-only but exposes the CommonJS exports object as `default`.
 * Call this before mounting an OpenTUI React root.
 */
export function installJsxDevRuntimeFallback(
  runtime: { jsxDEV?: unknown } | undefined = (
    reactJsxDevRuntime as { default?: { jsxDEV?: unknown } }
  ).default,
) {
  if (runtime && typeof runtime.jsxDEV !== "function") {
    runtime.jsxDEV = productionJsxDEV;
  }
}
