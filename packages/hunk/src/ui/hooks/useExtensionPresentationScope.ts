import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type {
  ExtensionReviewPresentationControls,
  ExtensionReviewPresentationScope,
} from "../../extension-api/types";
import type { ExtensionLoadResult } from "../../extensions/types";
import type { DiffFile } from "../../core/changeset/model";
import {
  createExtensionPresentationScopeStore,
  type ExtensionPresentationScopeStore,
} from "../lib/extensionPresentationScope";

/** Keep extension-owned presentation scopes transient across reloads and registry retirement. */
export function useExtensionPresentationScope({
  extensions,
  files,
  getGeneration,
}: {
  extensions?: ExtensionLoadResult;
  files: readonly DiffFile[];
  getGeneration: () => string | null;
}) {
  const filesRef = useRef(files);
  filesRef.current = files;
  const generationRef = useRef(getGeneration);
  generationRef.current = getGeneration;
  const [, setChange] = useState(0);
  const storeRef = useRef<ExtensionPresentationScopeStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createExtensionPresentationScopeStore({
      getGeneration: () => generationRef.current(),
      getFiles: () => filesRef.current,
      onChange: () => setChange((value) => value + 1),
    });
  }
  const store = storeRef.current;
  const registry = extensions?.registry;
  const activeRegistryRef = useRef(registry);
  activeRegistryRef.current = registry;
  const generation = getGeneration();
  const controlsRef = useRef<{
    owner: typeof registry;
    byExtension: Map<string, ExtensionReviewPresentationControls>;
  }>({ owner: registry, byExtension: new Map() });

  // A load result can be recreated without retiring its registry. A replacement registry,
  // even with identical extension metadata, owns a new lifecycle and no previous scopes.
  useLayoutEffect(() => {
    store.clearAll();
  }, [generation, registry, store]);

  const clearExtensionScope = useCallback(
    (extensionId: string) => store.clear(extensionId),
    [store],
  );
  /**
   * Return the controls one extension holds for as long as its registry lives.
   *
   * The object stays the same until then, so a mounted pane that receives it can tell that nothing
   * it was given has changed. Controls from a replaced registry stop working and are let go here.
   */
  const createControls = useCallback(
    (extensionId: string): ExtensionReviewPresentationControls => {
      const owner = activeRegistryRef.current;
      if (controlsRef.current.owner !== owner) {
        controlsRef.current = { owner, byExtension: new Map() };
      }
      const existing = controlsRef.current.byExtension.get(extensionId);
      if (existing) return existing;

      const controls: ExtensionReviewPresentationControls = {
        setPresentationScope(scope: ExtensionReviewPresentationScope) {
          return (
            owner !== undefined &&
            owner === activeRegistryRef.current &&
            store.set(extensionId, scope)
          );
        },
        clearPresentationScope() {
          if (owner === activeRegistryRef.current) store.clear(extensionId);
        },
      };
      controlsRef.current.byExtension.set(extensionId, controls);
      return controls;
    },
    [store],
  );

  return {
    scope: store.get(),
    createControls,
    clearExtensionScope,
  };
}
