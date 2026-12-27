/** Whether one file's section is near enough to the viewport to draw, as an observer saw it. */
export interface FileProximity {
  fileKey: string;
  near: boolean;
}

/** The files to mount next, and the ones that left since. */
export interface MountedFilesUpdate {
  mounted: ReadonlySet<string>;
  unmounted: readonly string[];
}

/**
 * Applies one batch of viewport observations to the set of mounted files.
 *
 * An observer that falls behind delivers several observations of one file together, oldest
 * first. Only the newest says where the file is now, so a file that left and came back within
 * one batch stays mounted, and one that came and went never mounts. Returns the same set when
 * nothing changed, so an unchanged batch does not re-render the stream.
 */
export function updateMountedFiles(
  mounted: ReadonlySet<string>,
  observations: Iterable<FileProximity>,
): MountedFilesUpdate {
  const latest = new Map<string, boolean>();
  for (const { fileKey, near } of observations) latest.set(fileKey, near);

  let next: Set<string> | undefined;
  const unmounted: string[] = [];
  for (const [fileKey, near] of latest) {
    if (near === mounted.has(fileKey)) continue;
    next ??= new Set(mounted);
    if (near) {
      next.add(fileKey);
    } else {
      next.delete(fileKey);
      unmounted.push(fileKey);
    }
  }
  return { mounted: next ?? mounted, unmounted };
}
