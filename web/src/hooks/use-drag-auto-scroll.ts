import { useEffect, useRef } from 'react';

import { edgeScrollStep } from '@/lib/sidebar-tree';

/**
 * Scrolls the referenced container while an in-app drag hovers near its top
 * or bottom edge. Native drag-and-drop auto-scroll is unreliable inside nested
 * `overflow: auto` containers (and absent in the macOS WebView), so a long
 * tree could not be dragged past the first screen.
 *
 * The pointer is tracked on the whole document so the scroll keeps going when
 * the pointer overshoots the container into the header or footer above or
 * below it, as long as it stays in the container's column.
 */
export function useDragAutoScroll<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T>(null);

  useEffect(() => {
    if (!active) return;
    let pointer: { x: number; y: number } | null = null;
    let frame = 0;

    const tick = () => {
      const container = ref.current;
      if (container && pointer) {
        const rect = container.getBoundingClientRect();
        const inColumn = pointer.x >= rect.left && pointer.x <= rect.right;
        const step = inColumn ? edgeScrollStep(pointer.y, rect.top, rect.bottom) : 0;
        if (step) container.scrollTop += step;
      }
      frame = requestAnimationFrame(tick);
    };
    const onDragOver = (event: DragEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
    };
    // `relatedTarget` is null when the pointer leaves the window.
    const onDragLeave = (event: DragEvent) => {
      if (!event.relatedTarget) pointer = null;
    };

    document.addEventListener('dragover', onDragOver, true);
    document.addEventListener('dragleave', onDragLeave, true);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('dragover', onDragOver, true);
      document.removeEventListener('dragleave', onDragLeave, true);
    };
  }, [active]);

  return ref;
}
