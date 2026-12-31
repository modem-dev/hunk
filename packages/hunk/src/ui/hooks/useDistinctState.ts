import { useCallback, useRef, useState } from "react";

/**
 * Holds state whose setter ignores a value it already holds.
 *
 * React can only skip an unchanged update before rendering when the component has no other work
 * recorded, so effects that re-publish the same answer after every commit would otherwise run a
 * component like App a second time per keypress. An updater function runs immediately against the
 * latest value set, not during the next render.
 */
export function useDistinctState<T>(initial: T | (() => T)) {
  const [value, setValue] = useState(initial);
  const latestRef = useRef(value);

  const setDistinctValue = useCallback((next: T | ((current: T) => T)) => {
    const resolved =
      typeof next === "function" ? (next as (current: T) => T)(latestRef.current) : next;
    if (Object.is(resolved, latestRef.current)) return;
    latestRef.current = resolved;
    setValue(() => resolved);
  }, []);

  return [value, setDistinctValue] as const;
}
