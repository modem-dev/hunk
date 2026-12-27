import { useEffect, useRef } from "react";
import {
  startInputWatch,
  type InputWatch,
  type WatchedInputRuntime,
} from "../../core/watch/inputWatch";
import type { ReloadContext } from "../../core/bootstrap";
import type { CliInput } from "../../core/run/commandInputs";

export type { WatchedInputRuntime };

const defaultRuntime: WatchedInputRuntime = {};

/**
 * Arm the shared input watch for the mounted input and re-arm it after every reload. The running
 * watch is handed to the next arming rather than closed first, so a reload can keep its observer.
 */
export function useWatchedInput({
  enabled,
  input,
  reloadContext,
  onReloadPending,
  refresh,
  runtime = defaultRuntime,
}: {
  enabled: boolean;
  input: CliInput;
  onReloadPending?: () => void;
  reloadContext: ReloadContext;
  refresh: () => void | Promise<void>;
  runtime?: WatchedInputRuntime;
}) {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const pendingRef = useRef(onReloadPending);
  pendingRef.current = onReloadPending;

  const watchRef = useRef<InputWatch | undefined>(undefined);

  useEffect(() => {
    if (!enabled) {
      watchRef.current?.close();
      watchRef.current = undefined;
      return;
    }

    watchRef.current = startInputWatch(
      {
        input,
        reloadContext,
        onReloadPending: () => pendingRef.current?.(),
        refresh: () => refreshRef.current(),
        runtime,
      },
      watchRef.current,
    );
  }, [enabled, input, reloadContext, runtime]);

  // Only unmounting ends the watch; the effect above replaces it between reloads.
  useEffect(
    () => () => {
      watchRef.current?.close();
      watchRef.current = undefined;
    },
    [],
  );
}
