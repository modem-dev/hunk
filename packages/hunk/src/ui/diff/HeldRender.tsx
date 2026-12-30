import { useRef, type ReactNode } from "react";

/**
 * Keeps showing the children it last rendered for as long as it is held.
 *
 * React skips a subtree whose element has not changed, so rows out of sight cost nothing while the
 * visible ones are drawn again. A new height always releases the hold: whatever stands below the
 * children is placed by measured geometry and must not move because of an old render.
 */
export function HeldRender({
  children,
  held,
  height,
}: {
  children: ReactNode;
  held: boolean;
  /** Measured height of the children, when they have been measured. */
  height: number | undefined;
}) {
  const shownRef = useRef({ children, height });
  if (!held || shownRef.current.height !== height) shownRef.current = { children, height };
  return shownRef.current.children;
}
