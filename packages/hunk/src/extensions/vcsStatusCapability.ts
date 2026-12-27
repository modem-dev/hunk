import type { ExtensionVcsStatusCapability } from "../extension-api/types";

/** Return one published value as a status capability, or say which part of its shape is wrong. */
export function requireVcsStatusCapability(value: unknown): ExtensionVcsStatusCapability {
  if (!value || typeof value !== "object")
    throw new Error("VCS status must be a capability object.");
  const { read, readSiblings, planReview, watchPlan } = value as ExtensionVcsStatusCapability;
  if (
    typeof read !== "function" ||
    typeof readSiblings !== "function" ||
    typeof planReview !== "function" ||
    (watchPlan !== undefined && typeof watchPlan !== "function")
  ) {
    throw new Error("VCS status must provide read(), readSiblings(), and planReview() functions.");
  }
  return value as ExtensionVcsStatusCapability;
}
