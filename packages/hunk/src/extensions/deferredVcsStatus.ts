/**
 * Registers a provider's optional status capability without loading its result schemas.
 *
 * Every launch registers the bundled providers, but only `hunk status` reads one. The shape is
 * still checked at registration, where a malformed adapter is reported; `vcsStatus.ts`, which
 * validates what the provider returns, loads with the first call.
 */
import type { ExtensionVcsStatusCapability } from "../extension-api/types";
import { requireVcsStatusCapability } from "./vcsStatusCapability";

/** Check a status capability now and wrap it with result validation on first use. */
export function deferVcsStatusCapability(value: unknown): ExtensionVcsStatusCapability | undefined {
  if (value === undefined) return undefined;
  const capability = requireVcsStatusCapability(value);
  let validated: Promise<ExtensionVcsStatusCapability> | undefined;
  const load = () =>
    (validated ??= import("./vcsStatus").then(
      ({ toInternalVcsStatus }) => toInternalVcsStatus(capability)!,
    ));

  return {
    read: async (input, context) => (await load()).read(input, context),
    readSiblings: async (current, context) => (await load()).readSiblings(current, context),
    planReview: async (current, actionId, context) =>
      (await load()).planReview(current, actionId, context),
    ...(capability.watchPlan && {
      watchPlan: async (current, context) => (await load()).watchPlan!(current, context),
    }),
  };
}
