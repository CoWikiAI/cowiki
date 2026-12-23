/** Height of the band at each edge of the tree that scrolls it during a drag. */
export const EDGE_SCROLL_ZONE = 48;
/** Fastest auto-scroll speed, reached at (or past) the very edge. */
export const EDGE_SCROLL_MAX_STEP = 18;

/**
 * Pixels to scroll the tree this frame while dragging with the pointer at
 * `pointerY`: negative scrolls up, positive scrolls down, 0 outside both edge
 * bands. Speed ramps up linearly toward the edge, and a pointer beyond the
 * container (over the header or footer) scrolls at full speed.
 */
export function edgeScrollStep(pointerY: number, top: number, bottom: number): number {
  const zone = Math.min(EDGE_SCROLL_ZONE, (bottom - top) / 3);
  if (zone <= 0) return 0;
  const speed = (depth: number) => Math.ceil(EDGE_SCROLL_MAX_STEP * Math.min(1, depth / zone));
  if (pointerY < top + zone) return -speed(top + zone - pointerY);
  if (pointerY > bottom - zone) return speed(pointerY - (bottom - zone));
  return 0;
}

/** Drag payload for moving a Knowledge tree item onto a folder. */
export const TREE_DRAG_TYPE = 'application/x-cowiki-path';

export function parentPath(path: string): string {
  const separator = path.lastIndexOf('/');
  return separator === -1 ? '' : path.slice(0, separator);
}

export function pathName(path: string): string {
  return path.split('/').pop() || path;
}

/** True when `path` is `root` itself or lives somewhere under it. */
export function isWithinPath(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/**
 * Folder an item lands in when dropped on a tree row: a folder row takes it,
 * a page row hands it to the page's own folder (`''` is the Space root).
 */
export function dropFolderForRow(path: string, isFolder: boolean): string {
  return isFolder ? path : parentPath(path);
}

/** Destination path after dropping `from` into `targetFolder` (`''` is the Space root). */
export function moveDestination(from: string, targetFolder: string): string {
  const name = pathName(from);
  return targetFolder ? `${targetFolder}/${name}` : name;
}

/**
 * A tree item can move into a folder when the drop is not onto itself, not
 * into its own subtree, and would actually change its parent.
 */
export function canMovePath(from: string, targetFolder: string): boolean {
  if (!from) return false;
  if (isWithinPath(targetFolder, from)) return false;
  return moveDestination(from, targetFolder) !== from;
}
