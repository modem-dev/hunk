import type { MouseEvent as TuiMouseEvent } from "@opentui/core";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from "react";
import { blendHex } from "../../lib/color";
import { TRANSPARENT_BACKGROUND, type AppTheme } from "../../themes";

const HIDE_DELAY_MS = 2000;
const SCROLLBAR_WIDTH = 1;
const MIN_THUMB_HEIGHT = 2;
/** How much of the accent survives in the idle thumb after blending toward the pane. */
const IDLE_THUMB_ACCENT_MIX = 0.45;

/**
 * Blend the accent into the surface behind the idle thumb.
 *
 * A foreground token such as `muted` reads as a bright stripe, while
 * `accentMuted` can disappear into the track on some themes. The blend keeps
 * the scrollbar tinted but lets the dragged accent stand out. A transparent
 * pane has no color of its own — the color helper reads the sentinel as black —
 * so the thumb blends into the painted track instead and stays distinct from it.
 */
export function idleScrollbarThumbColor(theme: AppTheme) {
  const surface = theme.panel === TRANSPARENT_BACKGROUND ? theme.border : theme.panel;
  return blendHex(theme.accent, surface, IDLE_THUMB_ACCENT_MIX);
}

export interface VerticalScrollbarScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const defaultScheduler: VerticalScrollbarScheduler = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

type ScheduledHide = {
  handle: unknown;
  scheduler: VerticalScrollbarScheduler;
};

export interface VerticalScrollbarHandle {
  show: () => void;
}

interface VerticalScrollbarProps {
  scrollRef: RefObject<{
    scrollTop: number;
    scrollTo: (y: number) => void;
    viewport: { height: number };
  } | null>;
  contentHeight: number;
  theme: AppTheme;
  height: number;
  onActivity?: () => void;
  hideDelayMs?: number;
  scheduler?: VerticalScrollbarScheduler;
}

export const VerticalScrollbar = forwardRef<VerticalScrollbarHandle, VerticalScrollbarProps>(
  function VerticalScrollbar(
    {
      scrollRef,
      contentHeight,
      theme,
      height,
      onActivity,
      hideDelayMs = HIDE_DELAY_MS,
      scheduler = defaultScheduler,
    },
    ref,
  ) {
    const [isVisible, setIsVisible] = useState(false);
    const [isDraggingState, setIsDraggingState] = useState(false);
    const isDraggingRef = useRef(false);
    const dragStartYRef = useRef(0);
    const dragStartScrollRef = useRef(0);
    const hideTimerRef = useRef<ScheduledHide | null>(null);
    const hideGenerationRef = useRef(0);
    const optionsRef = useRef({ hideDelayMs, onActivity, scheduler });
    optionsRef.current = { hideDelayMs, onActivity, scheduler };

    /** Schedules a full auto-hide window and supersedes any earlier callback. */
    const scheduleHide = useCallback(() => {
      const generation = hideGenerationRef.current + 1;
      hideGenerationRef.current = generation;

      const pending = hideTimerRef.current;
      hideTimerRef.current = null;
      pending?.scheduler.clearTimeout(pending.handle);

      const options = optionsRef.current;
      const handle = options.scheduler.setTimeout(() => {
        if (hideGenerationRef.current !== generation) return;
        hideTimerRef.current = null;
        if (!isDraggingRef.current) {
          setIsVisible(false);
        }
      }, options.hideDelayMs);
      hideTimerRef.current = { handle, scheduler: options.scheduler };
    }, []);

    const show = useCallback(() => {
      setIsVisible(true);
      scheduleHide();
      optionsRef.current.onActivity?.();
    }, [scheduleHide]);

    useImperativeHandle(ref, () => ({ show }), [show]);

    useEffect(() => {
      return () => {
        hideGenerationRef.current += 1;
        const pending = hideTimerRef.current;
        hideTimerRef.current = null;
        pending?.scheduler.clearTimeout(pending.handle);
      };
    }, []);

    // Don't show if content fits in viewport
    const viewportHeight = height;
    const shouldShow = contentHeight > viewportHeight && isVisible;
    const idleThumbColor = idleScrollbarThumbColor(theme);

    // Calculate thumb metrics
    const trackHeight = viewportHeight;
    const scrollRatio = viewportHeight / contentHeight;
    const thumbHeight = Math.max(MIN_THUMB_HEIGHT, Math.floor(trackHeight * scrollRatio));
    const maxThumbY = trackHeight - thumbHeight;

    const scrollTop = scrollRef.current?.scrollTop ?? 0;
    const maxScroll = contentHeight - viewportHeight;
    const scrollPercent = maxScroll > 0 ? scrollTop / maxScroll : 0;
    const thumbY = Math.floor(scrollPercent * maxThumbY);

    const handleMouseDown = (event: TuiMouseEvent) => {
      if (event.button !== 0) return;

      const currentScrollTop = scrollRef.current?.scrollTop ?? 0;
      isDraggingRef.current = true;
      setIsDraggingState(true);
      dragStartYRef.current = event.y;
      dragStartScrollRef.current = currentScrollTop;
      show();
      event.preventDefault();
      event.stopPropagation();
    };

    const handleMouseDrag = (event: TuiMouseEvent) => {
      if (!isDraggingRef.current) {
        return;
      }

      const deltaY = event.y - dragStartYRef.current;
      // Guard against division by zero when thumb fills track (maxThumbY = 0) or no scroll needed
      const pixelsPerRow = maxThumbY > 0 && maxScroll > 0 ? maxThumbY / maxScroll : 1;
      const scrollDelta = deltaY / pixelsPerRow;
      const newScrollTop = Math.max(
        0,
        Math.min(maxScroll, dragStartScrollRef.current + scrollDelta),
      );

      scrollRef.current?.scrollTo(newScrollTop);
      show();
      event.preventDefault();
      event.stopPropagation();
    };

    const handleTrackClick = (event: TuiMouseEvent) => {
      if (event.button !== 0) return;

      // Calculate where on the track was clicked
      // Note: event.y is relative to the scrollbar container since the component
      // is positioned at top: 0. If scrollbar position changes, this needs adjustment.
      const clickY = event.y;

      // If clicked above thumb, scroll up one viewport
      // If clicked below thumb, scroll down one viewport
      if (clickY < thumbY) {
        const newScrollTop = Math.max(0, scrollTop - viewportHeight);
        scrollRef.current?.scrollTo(newScrollTop);
      } else if (clickY >= thumbY + thumbHeight) {
        const newScrollTop = Math.min(maxScroll, scrollTop + viewportHeight);
        scrollRef.current?.scrollTo(newScrollTop);
      }

      show();
      event.preventDefault();
      event.stopPropagation();
    };

    const handleMouseUp = (event?: TuiMouseEvent) => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      setIsDraggingState(false);
      scheduleHide();
      event?.preventDefault();
      event?.stopPropagation();
    };

    if (!shouldShow) {
      return null;
    }

    return (
      <box
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          width: SCROLLBAR_WIDTH,
          height: trackHeight,
          backgroundColor: theme.panel,
          zIndex: 2,
        }}
      >
        {/* Track background */}
        <box
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: SCROLLBAR_WIDTH,
            height: trackHeight,
            backgroundColor: theme.border,
          }}
          onMouseDown={handleTrackClick}
        />
        {/* Thumb */}
        <box
          style={{
            position: "absolute",
            top: thumbY,
            left: 0,
            width: SCROLLBAR_WIDTH,
            height: thumbHeight,
            backgroundColor: isDraggingState ? theme.accent : idleThumbColor,
          }}
          onMouseDown={handleMouseDown}
          onMouseDrag={handleMouseDrag}
          onMouseUp={handleMouseUp}
          onMouseDragEnd={handleMouseUp}
        />
      </box>
    );
  },
);
