import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  MIN_SCALE,
  clampTransform,
  createViewportTransform,
  doubleTapToggle,
  isViewportZoomed,
  panBy,
  transformSignature,
  zoomAtPoint,
  type HeSlide,
  type IhcSlide,
  type ViewportPoint,
  type ViewportSize,
  type ViewportTransform,
} from '../core';
import { resolvePackAssetUrl } from '../storage';
import {
  formatCssTransform,
  formatScaleBadge,
  getHePowerLabel,
  getPinchGeometry,
  isSafeExternalHttpUrl,
} from './slideUtils';

export interface SlideViewerProps {
  heSlides: readonly HeSlide[];
  activeHeIndex: number;
  onSelectHeIndex: (index: number) => void;
  activeSlideMode: 'he' | 'ihc';
  activeIhcSlide: IhcSlide | null;
  onReturnToHe: () => void;
  baseUrl?: string;
  loadingPack: boolean;
  packError: string | null;
  emptyReason: 'no-pack' | 'empty-filter' | null;
  categoryLabel: string;
  difficultyLabel: string;
  onRetryPack: () => void;
  onShowAllDifficulty: () => void;
  onOpenCategoryMap: () => void;
  ladderExpanded?: boolean;
}

interface LocalZoomStore {
  getSnapshot: () => number;
  subscribe: (listener: () => void) => () => void;
  setScale: (nextScale: number) => void;
}

function createLocalZoomStore(): LocalZoomStore {
  let scale = MIN_SCALE;
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => scale,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setScale: (nextScale: number) => {
      if (scale === nextScale) {
        return;
      }
      scale = nextScale;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

const ZOOM_STEP_FACTOR = 1.5;
const WHEEL_ZOOM_FACTOR = 1.2;
const SWIPE_THRESHOLD_PX = 48;
const DOUBLE_TAP_WINDOW_MS = 320;
const DOUBLE_TAP_DISTANCE_PX = 36;

interface TouchTrackState {
  id: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  maxMovedSq: number;
  fromPinch: boolean;
}

export function SlideViewer({
  heSlides,
  activeHeIndex,
  onSelectHeIndex,
  activeSlideMode,
  activeIhcSlide,
  onReturnToHe,
  baseUrl,
  loadingPack,
  packError,
  emptyReason,
  categoryLabel,
  difficultyLabel,
  onRetryPack,
  onShowAllDifficulty,
  onOpenCategoryMap,
  ladderExpanded = false,
}: SlideViewerProps) {
  const viewerRootRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const appliedNodeRef = useRef<HTMLDivElement | null>(null);

  const transformRef = useRef<ViewportTransform>(createViewportTransform());
  const lastSignatureRef = useRef<string | null>(null);

  const activePointersRef = useRef<Map<number, ViewportPoint>>(new Map());
  const pinchDistanceRef = useRef<number | null>(null);
  const pinchMidpointRef = useRef<ViewportPoint | null>(null);
  const swipeTrackRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    maxMovedSq: number;
    fromPinch?: boolean;
  } | null>(null);
  const usingNativeTouchRef = useRef(false);
  const touchTrackRef = useRef<TouchTrackState | null>(null);
  const touchPinchDistanceRef = useRef<number | null>(null);
  const touchPinchMidpointRef = useRef<ViewportPoint | null>(null);
  const canInteractRef = useRef(false);
  const handleCyclePowerRef = useRef<(direction: -1 | 1) => void>(() => {});
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const lastTouchDoubleTapTsRef = useRef<number>(-1000);

  const [zoomStore] = useState<LocalZoomStore>(() => createLocalZoomStore());
  const displayScale = useSyncExternalStore(
    zoomStore.subscribe,
    zoomStore.getSnapshot,
    zoomStore.getSnapshot,
  );

  const showingIhc = activeSlideMode === 'ihc' && activeIhcSlide !== null;
  const activeHeSlide = heSlides[activeHeIndex] ?? heSlides[0] ?? null;
  const currentSlide = showingIhc ? activeIhcSlide : activeHeSlide;
  const resolvedSlideUrl = currentSlide
    ? resolvePackAssetUrl(currentSlide.url, baseUrl)
    : '';

  const [retryAttempt, setRetryAttempt] = useState(0);
  const [imageFailure, setImageFailure] = useState<{ url: string; attempt: number } | null>(
    null,
  );
  const [attributionOpenKey, setAttributionOpenKey] = useState<string | null>(null);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isCssFullscreen, setIsCssFullscreen] = useState(false);

  const isFullscreen = isNativeFullscreen || isCssFullscreen;
  const slideStageKey = `${showingIhc ? 'ihc' : 'he'}:${
    showingIhc ? (activeIhcSlide?.stain ?? 'ihc') : activeHeIndex
  }:${resolvedSlideUrl}:${retryAttempt}`;

  const hasImageError = Boolean(
    currentSlide &&
      imageFailure &&
      imageFailure.url === resolvedSlideUrl &&
      imageFailure.attempt === retryAttempt,
  );
  const canInteractWithImage = Boolean(
    currentSlide && !hasImageError && emptyReason === null,
  );
  const isZoomed = canInteractWithImage && isViewportZoomed(displayScale);
  const showAttribution = Boolean(currentSlide && attributionOpenKey === slideStageKey);

  const clearPointerState = useCallback(() => {
    activePointersRef.current.clear();
    pinchDistanceRef.current = null;
    pinchMidpointRef.current = null;
    swipeTrackRef.current = null;
  }, []);

  const clearActivePointers = useCallback(() => {
    clearPointerState();
    touchTrackRef.current = null;
    touchPinchDistanceRef.current = null;
    touchPinchMidpointRef.current = null;
    usingNativeTouchRef.current = false;
  }, [clearPointerState]);

  const getViewportSize = useCallback((): ViewportSize => {
    const el = viewportRef.current;
    if (!el) {
      return { width: 800, height: 500 };
    }
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
    if (el.clientWidth > 0 && el.clientHeight > 0) {
      return { width: el.clientWidth, height: el.clientHeight };
    }
    const fallbackWidth =
      typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 800;
    const fallbackHeight =
      typeof window !== 'undefined' && window.innerHeight > 0
        ? Math.max(200, Math.round(window.innerHeight * 0.44))
        : 500;
    return { width: fallbackWidth, height: fallbackHeight };
  }, []);

  const applyTransform = useCallback(
    (candidate: ViewportTransform) => {
      const stageEl = stageRef.current;
      if (!stageEl) {
        return;
      }

      const viewport = getViewportSize();
      const clamped = clampTransform(candidate, viewport);
      const sig = transformSignature(clamped);

      const nodeChanged = appliedNodeRef.current !== stageEl;
      const sigChanged = lastSignatureRef.current !== sig;

      if (!nodeChanged && !sigChanged) {
        return;
      }

      transformRef.current = clamped;
      lastSignatureRef.current = sig;
      stageEl.style.transform = formatCssTransform(clamped);
      appliedNodeRef.current = stageEl;

      zoomStore.setScale(clamped.scale);
    },
    [getViewportSize, zoomStore],
  );

  // Reset transform, pointer tracking, DOM style, and zoom badge/cursor synchronously before paint on slide switches or image retries
  useLayoutEffect(() => {
    clearActivePointers();
    lastTapRef.current = null;

    const identity = createViewportTransform();
    const sig = transformSignature(identity);
    transformRef.current = identity;

    const stageEl = stageRef.current;
    if (!stageEl || !canInteractWithImage || !resolvedSlideUrl) {
      appliedNodeRef.current = null;
      lastSignatureRef.current = null;
      zoomStore.setScale(MIN_SCALE);
      return;
    }

    const nodeChanged = appliedNodeRef.current !== stageEl;
    const sigChanged = lastSignatureRef.current !== sig;
    if (nodeChanged || sigChanged) {
      lastSignatureRef.current = sig;
      stageEl.style.transform = formatCssTransform(identity);
      appliedNodeRef.current = stageEl;
    }
    zoomStore.setScale(MIN_SCALE);
  }, [
    slideStageKey,
    canInteractWithImage,
    resolvedSlideUrl,
    zoomStore,
    clearActivePointers,
  ]);

  // Clear active touch/pointer state if the window loses focus or tab goes hidden
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        clearActivePointers();
      }
    };
    window.addEventListener('blur', clearActivePointers);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('blur', clearActivePointers);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [clearActivePointers]);

  // Keep pan/scale clamped when viewport container resizes
  useEffect(() => {
    const viewportEl = viewportRef.current;
    if (!viewportEl || typeof ResizeObserver !== 'function') {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (!stageRef.current || !canInteractWithImage) return;
      const next = clampTransform(transformRef.current, getViewportSize());
      const sig = transformSignature(next);
      if (sig !== lastSignatureRef.current) {
        transformRef.current = next;
        lastSignatureRef.current = sig;
        stageRef.current.style.transform = formatCssTransform(next);
        zoomStore.setScale(next.scale);
      }
    });
    observer.observe(viewportEl);
    return () => observer.disconnect();
  }, [canInteractWithImage, getViewportSize, zoomStore]);

  // Sync native Fullscreen API state
  useEffect(() => {
    const handleFullscreenChange = () => {
      const rootEl = viewerRootRef.current;
      setIsNativeFullscreen(Boolean(rootEl && document.fullscreenElement === rootEl));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  // Global Escape listener so closing Attribution via × (moving focus to document.body) never traps CSS fullscreen
  useEffect(() => {
    if (!isCssFullscreen && !showAttribution) {
      return;
    }
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showAttribution) {
        setAttributionOpenKey(null);
      } else if (isCssFullscreen) {
        setIsCssFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => {
      window.removeEventListener('keydown', handleWindowKeyDown);
    };
  }, [isCssFullscreen, showAttribution]);

  const toLocalPoint = useCallback((clientX: number, clientY: number): ViewportPoint => {
    const el = viewportRef.current;
    if (!el) {
      return { x: clientX, y: clientY };
    }
    const rect = el.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }, []);

  const handleZoomByFactor = useCallback(
    (factor: number) => {
      if (!canInteractWithImage) return;
      const viewport = getViewportSize();
      const center = { x: viewport.width / 2, y: viewport.height / 2 };
      const current = transformRef.current;
      const next = zoomAtPoint(current, current.scale * factor, center, viewport);
      applyTransform(next);
    },
    [applyTransform, canInteractWithImage, getViewportSize],
  );

  const handleResetZoom = useCallback(() => {
    if (!canInteractWithImage) return;
    applyTransform(createViewportTransform());
    // Reconcile badge/cursor UI even if DOM transform was already identity
    zoomStore.setScale(MIN_SCALE);
  }, [applyTransform, canInteractWithImage, zoomStore]);

  const handleSelectPower = useCallback(
    (index: number) => {
      onSelectHeIndex(index);
      if (showingIhc) {
        onReturnToHe();
      }
    },
    [onReturnToHe, onSelectHeIndex, showingIhc],
  );

  const handleCyclePower = useCallback(
    (direction: -1 | 1) => {
      if (heSlides.length <= 1) return;
      if (showingIhc) {
        onReturnToHe();
        return;
      }
      const nextIndex = Math.max(0, Math.min(heSlides.length - 1, activeHeIndex + direction));
      if (nextIndex !== activeHeIndex) {
        onSelectHeIndex(nextIndex);
      }
    },
    [activeHeIndex, heSlides.length, onReturnToHe, onSelectHeIndex, showingIhc],
  );

  // Keep latest interaction flag and power-cycling callback available to persistent native touch listeners
  useLayoutEffect(() => {
    canInteractRef.current = canInteractWithImage;
    handleCyclePowerRef.current = handleCyclePower;
  }, [canInteractWithImage, handleCyclePower]);

  // Native { passive: false } Touch Event listeners reading live e.touches so Android Chrome never hijacks zoomed drags or leaks stale pointer IDs
  useEffect(() => {
    const viewportEl = viewportRef.current;
    if (!viewportEl) {
      return;
    }

    const resetTouchRefs = () => {
      touchTrackRef.current = null;
      touchPinchDistanceRef.current = null;
      touchPinchMidpointRef.current = null;
    };

    const reanchorSingleTouch = (touch: Touch, fromPinch: boolean) => {
      const pt = toLocalPoint(touch.clientX, touch.clientY);
      touchPinchDistanceRef.current = null;
      touchPinchMidpointRef.current = null;
      touchTrackRef.current = {
        id: touch.identifier,
        startX: pt.x,
        startY: pt.y,
        lastX: pt.x,
        lastY: pt.y,
        maxMovedSq: 0,
        fromPinch,
      };
    };

    const syncTwoTouchPinch = (t1: Touch, t2: Touch, applyDelta: boolean) => {
      const p1 = toLocalPoint(t1.clientX, t1.clientY);
      const p2 = toLocalPoint(t2.clientX, t2.clientY);
      const geom = getPinchGeometry(p1, p2);
      if (geom && geom.distance >= 4) {
        if (applyDelta) {
          const prevDist = touchPinchDistanceRef.current;
          const prevMid = touchPinchMidpointRef.current;
          if (prevDist !== null && prevDist >= 4 && prevMid) {
            const viewport = getViewportSize();
            const current = transformRef.current;
            const ratio = geom.distance / prevDist;
            const midDx = geom.midpoint.x - prevMid.x;
            const midDy = geom.midpoint.y - prevMid.y;
            const zoomed = zoomAtPoint(
              current,
              current.scale * ratio,
              prevMid,
              viewport,
            );
            applyTransform(panBy(zoomed, midDx, midDy, viewport));
          }
        }
        touchPinchDistanceRef.current = geom.distance;
        touchPinchMidpointRef.current = geom.midpoint;
      } else {
        touchPinchDistanceRef.current = null;
        touchPinchMidpointRef.current = null;
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (!canInteractRef.current) {
        return;
      }
      clearPointerState();
      usingNativeTouchRef.current = true;

      if (e.touches.length >= 2 && e.cancelable) {
        e.preventDefault();
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        if (t) {
          reanchorSingleTouch(t, false);
        } else {
          resetTouchRefs();
        }
      } else if (e.touches.length === 2) {
        touchTrackRef.current = null;
        lastTapRef.current = null;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        if (t1 && t2) {
          syncTwoTouchPinch(t1, t2, false);
        } else {
          touchPinchDistanceRef.current = null;
          touchPinchMidpointRef.current = null;
        }
      } else {
        resetTouchRefs();
        lastTapRef.current = null;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!canInteractRef.current) {
        return;
      }
      if (e.cancelable) {
        e.preventDefault();
      }

      if (e.touches.length === 2) {
        touchTrackRef.current = null;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        if (t1 && t2) {
          syncTwoTouchPinch(t1, t2, true);
        } else {
          touchPinchDistanceRef.current = null;
          touchPinchMidpointRef.current = null;
        }
        return;
      }

      if (e.touches.length === 1) {
        touchPinchDistanceRef.current = null;
        touchPinchMidpointRef.current = null;
        const t = e.touches[0];
        if (!t) {
          touchTrackRef.current = null;
          return;
        }

        const pt = toLocalPoint(t.clientX, t.clientY);
        const tracker = touchTrackRef.current;
        if (!tracker || tracker.id !== t.identifier) {
          reanchorSingleTouch(t, true);
          return;
        }

        const dx = pt.x - tracker.lastX;
        const dy = pt.y - tracker.lastY;
        tracker.lastX = pt.x;
        tracker.lastY = pt.y;
        const totalDx = pt.x - tracker.startX;
        const totalDy = pt.y - tracker.startY;
        const distSq = totalDx * totalDx + totalDy * totalDy;
        if (distSq > tracker.maxMovedSq) {
          tracker.maxMovedSq = distSq;
        }

        if (isViewportZoomed(transformRef.current.scale)) {
          applyTransform(panBy(transformRef.current, dx, dy, getViewportSize()));
        }
        return;
      }

      resetTouchRefs();
    };

    const finishTouch = (e: TouchEvent, cancelled: boolean) => {
      if (e.touches.length >= 3) {
        resetTouchRefs();
        lastTapRef.current = null;
        return;
      }

      if (e.touches.length === 2) {
        touchTrackRef.current = null;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        if (t1 && t2) {
          syncTwoTouchPinch(t1, t2, false);
        } else {
          touchPinchDistanceRef.current = null;
          touchPinchMidpointRef.current = null;
        }
        return;
      }

      // Smooth 2 -> 1 finger transition: re-anchor the remaining finger without jumping or triggering swipe/double-tap
      if (e.touches.length === 1) {
        const remainingTouch = e.touches[0];
        lastTapRef.current = null;
        if (remainingTouch) {
          reanchorSingleTouch(remainingTouch, true);
        } else {
          resetTouchRefs();
        }
        return;
      }

      const tracker = touchTrackRef.current;
      resetTouchRefs();
      usingNativeTouchRef.current = false;

      if (cancelled) {
        lastTapRef.current = null;
        return;
      }

      if (!canInteractRef.current || !tracker || tracker.fromPinch) {
        return;
      }

      let finalX = tracker.lastX;
      let finalY = tracker.lastY;
      let maxMovedSq = tracker.maxMovedSq;
      for (let i = 0; i < e.changedTouches.length; i += 1) {
        const ct = e.changedTouches[i];
        if (ct && ct.identifier === tracker.id) {
          const pt = toLocalPoint(ct.clientX, ct.clientY);
          finalX = pt.x;
          finalY = pt.y;
          const tdx = pt.x - tracker.startX;
          const tdy = pt.y - tracker.startY;
          const distSq = tdx * tdx + tdy * tdy;
          if (distSq > maxMovedSq) {
            maxMovedSq = distSq;
          }
          break;
        }
      }

      const totalDx = finalX - tracker.startX;
      const totalDy = finalY - tracker.startY;

      if (
        !isViewportZoomed(transformRef.current.scale) &&
        Math.abs(totalDx) >= SWIPE_THRESHOLD_PX &&
        Math.abs(totalDx) > Math.abs(totalDy) * 1.5
      ) {
        handleCyclePowerRef.current(totalDx < 0 ? 1 : -1);
        lastTapRef.current = null;
        if (e.cancelable) {
          e.preventDefault();
        }
        return;
      }

      if (maxMovedSq < 100) {
        const nowMs = e.timeStamp;
        const prevTap = lastTapRef.current;
        if (
          prevTap &&
          nowMs - prevTap.time <= DOUBLE_TAP_WINDOW_MS &&
          Math.hypot(finalX - prevTap.x, finalY - prevTap.y) <= DOUBLE_TAP_DISTANCE_PX
        ) {
          const toggled = doubleTapToggle(
            transformRef.current,
            { x: finalX, y: finalY },
            getViewportSize(),
          );
          applyTransform(toggled);
          lastTouchDoubleTapTsRef.current = nowMs;
          lastTapRef.current = null;
          if (e.cancelable) {
            e.preventDefault();
          }
        } else {
          lastTapRef.current = {
            time: nowMs,
            x: finalX,
            y: finalY,
          };
        }
      }
    };

    const handleTouchEnd = (e: TouchEvent) => finishTouch(e, false);
    const handleTouchCancel = (e: TouchEvent) => finishTouch(e, true);

    viewportEl.addEventListener('touchstart', handleTouchStart, { passive: false });
    viewportEl.addEventListener('touchmove', handleTouchMove, { passive: false });
    viewportEl.addEventListener('touchend', handleTouchEnd, { passive: false });
    viewportEl.addEventListener('touchcancel', handleTouchCancel, { passive: false });

    return () => {
      viewportEl.removeEventListener('touchstart', handleTouchStart);
      viewportEl.removeEventListener('touchmove', handleTouchMove);
      viewportEl.removeEventListener('touchend', handleTouchEnd);
      viewportEl.removeEventListener('touchcancel', handleTouchCancel);
    };
  }, [applyTransform, clearPointerState, getViewportSize, toLocalPoint]);

  const handleToggleFullscreen = useCallback(async () => {
    const rootEl = viewerRootRef.current;
    if (!rootEl) return;

    if (isNativeFullscreen) {
      try {
        if (typeof document.exitFullscreen === 'function') {
          await document.exitFullscreen();
        }
      } catch {
        // Ignore native exit errors
      }
      setIsCssFullscreen(false);
      return;
    }

    if (isCssFullscreen) {
      setIsCssFullscreen(false);
      return;
    }

    if (typeof rootEl.requestFullscreen === 'function') {
      try {
        await rootEl.requestFullscreen();
        if (document.fullscreenElement !== rootEl) {
          setIsCssFullscreen(true);
        }
        return;
      } catch {
        // Fall through to CSS fixed-inset fullscreen
      }
    }

    setIsCssFullscreen(true);
  }, [isCssFullscreen, isNativeFullscreen]);

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!canInteractWithImage) return;
      if (e.pointerType === 'touch' && usingNativeTouchRef.current) {
        return;
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      // A new primary touch cannot coexist with leftover dead touch IDs
      if (
        e.isPrimary &&
        e.pointerType === 'touch' &&
        activePointersRef.current.size > 0
      ) {
        clearActivePointers();
      }

      const pt = toLocalPoint(e.clientX, e.clientY);
      activePointersRef.current.set(e.pointerId, pt);

      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore synthetic event environments
      }

      if (activePointersRef.current.size === 1) {
        pinchDistanceRef.current = null;
        pinchMidpointRef.current = null;
        swipeTrackRef.current = {
          pointerId: e.pointerId,
          startX: pt.x,
          startY: pt.y,
          lastX: pt.x,
          lastY: pt.y,
          maxMovedSq: 0,
        };
      } else if (activePointersRef.current.size === 2) {
        swipeTrackRef.current = null;
        lastTapRef.current = null;
        const pts = [...activePointersRef.current.values()];
        const p1 = pts[0];
        const p2 = pts[1];
        const geom = p1 && p2 ? getPinchGeometry(p1, p2) : null;
        if (geom && geom.distance >= 4) {
          pinchDistanceRef.current = geom.distance;
          pinchMidpointRef.current = geom.midpoint;
        } else {
          pinchDistanceRef.current = null;
          pinchMidpointRef.current = null;
        }
      } else {
        swipeTrackRef.current = null;
        pinchDistanceRef.current = null;
        pinchMidpointRef.current = null;
      }
    },
    [canInteractWithImage, clearActivePointers, toLocalPoint],
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!canInteractWithImage) return;
      if (e.pointerType === 'touch' && usingNativeTouchRef.current) {
        return;
      }
      const prev = activePointersRef.current.get(e.pointerId);
      if (!prev) return;

      const nextPt = toLocalPoint(e.clientX, e.clientY);
      activePointersRef.current.set(e.pointerId, nextPt);

      if (activePointersRef.current.size === 2) {
        const pts = [...activePointersRef.current.values()];
        const p1 = pts[0];
        const p2 = pts[1];
        const geom = p1 && p2 ? getPinchGeometry(p1, p2) : null;
        if (geom && geom.distance >= 4) {
          const prevDist = pinchDistanceRef.current;
          const prevMid = pinchMidpointRef.current;
          if (prevDist && prevDist >= 4 && prevMid) {
            const viewport = getViewportSize();
            const current = transformRef.current;
            const ratio = geom.distance / prevDist;
            const midDx = geom.midpoint.x - prevMid.x;
            const midDy = geom.midpoint.y - prevMid.y;
            const zoomed = zoomAtPoint(
              current,
              current.scale * ratio,
              prevMid,
              viewport,
            );
            const pannedAndZoomed = panBy(zoomed, midDx, midDy, viewport);
            applyTransform(pannedAndZoomed);
          }
          pinchDistanceRef.current = geom.distance;
          pinchMidpointRef.current = geom.midpoint;
        } else {
          pinchDistanceRef.current = null;
          pinchMidpointRef.current = null;
        }
        return;
      }

      if (activePointersRef.current.size === 1) {
        const dx = nextPt.x - prev.x;
        const dy = nextPt.y - prev.y;

        const tracker = swipeTrackRef.current;
        if (tracker && tracker.pointerId === e.pointerId) {
          tracker.lastX = nextPt.x;
          tracker.lastY = nextPt.y;
          const totalDx = nextPt.x - tracker.startX;
          const totalDy = nextPt.y - tracker.startY;
          const distSq = totalDx * totalDx + totalDy * totalDy;
          if (distSq > tracker.maxMovedSq) {
            tracker.maxMovedSq = distSq;
          }
        }

        if (isViewportZoomed(transformRef.current.scale)) {
          const panned = panBy(transformRef.current, dx, dy, getViewportSize());
          applyTransform(panned);
        }
      }
    },
    [applyTransform, canInteractWithImage, getViewportSize, toLocalPoint],
  );

  const finishPointer = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      if (e.pointerType === 'touch' && usingNativeTouchRef.current) {
        return;
      }
      const tracker = swipeTrackRef.current;
      const hadPointer = activePointersRef.current.delete(e.pointerId);

      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore synthetic event environments
      }

      if (!hadPointer) {
        return;
      }

      const remaining = activePointersRef.current.size;
      if (remaining < 2) {
        pinchDistanceRef.current = null;
        pinchMidpointRef.current = null;
      }

      if (remaining === 2) {
        const pts = [...activePointersRef.current.values()];
        const p1 = pts[0];
        const p2 = pts[1];
        const geom = p1 && p2 ? getPinchGeometry(p1, p2) : null;
        if (geom && geom.distance >= 4) {
          pinchDistanceRef.current = geom.distance;
          pinchMidpointRef.current = geom.midpoint;
        } else {
          pinchDistanceRef.current = null;
          pinchMidpointRef.current = null;
        }
        return;
      }

      // Smooth 2 -> 1 finger transition: re-initialize pan tracker with the remaining finger
      if (remaining === 1) {
        const nextEntry = activePointersRef.current.entries().next().value;
        if (nextEntry) {
          const [remainingId, remainingPt] = nextEntry;
          swipeTrackRef.current = {
            pointerId: remainingId,
            startX: remainingPt.x,
            startY: remainingPt.y,
            lastX: remainingPt.x,
            lastY: remainingPt.y,
            maxMovedSq: 0,
            fromPinch: true,
          };
        }
        lastTapRef.current = null;
        return;
      }

      if (
        canInteractWithImage &&
        !cancelled &&
        tracker &&
        !tracker.fromPinch &&
        tracker.pointerId === e.pointerId
      ) {
        const totalDx = tracker.lastX - tracker.startX;
        const totalDy = tracker.lastY - tracker.startY;

        if (
          !isViewportZoomed(transformRef.current.scale) &&
          Math.abs(totalDx) >= SWIPE_THRESHOLD_PX &&
          Math.abs(totalDx) > Math.abs(totalDy) * 1.5
        ) {
          handleCyclePower(totalDx < 0 ? 1 : -1);
          swipeTrackRef.current = null;
          lastTapRef.current = null;
          return;
        }

        // Touch/pen double-tap zoom toggle
        if (e.pointerType !== 'mouse' && tracker.maxMovedSq < 100) {
          const nowMs = e.timeStamp;
          const prevTap = lastTapRef.current;
          if (
            prevTap &&
            nowMs - prevTap.time <= DOUBLE_TAP_WINDOW_MS &&
            Math.hypot(tracker.lastX - prevTap.x, tracker.lastY - prevTap.y) <=
              DOUBLE_TAP_DISTANCE_PX
          ) {
            const toggled = doubleTapToggle(
              transformRef.current,
              { x: tracker.lastX, y: tracker.lastY },
              getViewportSize(),
            );
            applyTransform(toggled);
            lastTouchDoubleTapTsRef.current = nowMs;
            lastTapRef.current = null;
          } else {
            lastTapRef.current = {
              time: nowMs,
              x: tracker.lastX,
              y: tracker.lastY,
            };
          }
        }
      }

      if (tracker && tracker.pointerId === e.pointerId) {
        swipeTrackRef.current = null;
      }
    },
    [applyTransform, canInteractWithImage, getViewportSize, handleCyclePower],
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!canInteractWithImage) return;
      if (
        lastTouchDoubleTapTsRef.current >= 0 &&
        Math.abs(e.timeStamp - lastTouchDoubleTapTsRef.current) < 400
      ) {
        return;
      }
      const point = toLocalPoint(e.clientX, e.clientY);
      const toggled = doubleTapToggle(transformRef.current, point, getViewportSize());
      applyTransform(toggled);
    },
    [applyTransform, canInteractWithImage, getViewportSize, toLocalPoint],
  );

  const handleWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      if (!canInteractWithImage || e.deltaY === 0) return;
      const factor = e.deltaY < 0 ? WHEEL_ZOOM_FACTOR : 1 / WHEEL_ZOOM_FACTOR;
      const focal = toLocalPoint(e.clientX, e.clientY);
      const next = zoomAtPoint(
        transformRef.current,
        transformRef.current.scale * factor,
        focal,
        getViewportSize(),
      );
      applyTransform(next);
    },
    [applyTransform, canInteractWithImage, getViewportSize, toLocalPoint],
  );

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>) => {
      switch (e.key) {
        case 'ArrowLeft':
          e.preventDefault();
          handleCyclePower(-1);
          break;
        case 'ArrowRight':
          e.preventDefault();
          handleCyclePower(1);
          break;
        case '+':
        case '=':
          e.preventDefault();
          handleZoomByFactor(ZOOM_STEP_FACTOR);
          break;
        case '-':
        case '_':
          e.preventDefault();
          handleZoomByFactor(1 / ZOOM_STEP_FACTOR);
          break;
        case '0':
          e.preventDefault();
          handleResetZoom();
          break;
        case 'f':
        case 'F':
          e.preventDefault();
          void handleToggleFullscreen();
          break;
      }
    },
    [
      handleCyclePower,
      handleResetZoom,
      handleToggleFullscreen,
      handleZoomByFactor,
    ],
  );

  const containerSizeClass = isFullscreen
    ? 'fixed inset-0 z-50 h-dvh w-screen'
    : ladderExpanded
      ? 'relative h-[28dvh] min-h-[150px] max-h-[38dvh] sm:h-[36dvh] shrink-0'
      : 'relative h-[44dvh] min-h-[200px] max-h-[58dvh] sm:h-[54dvh] md:h-[60dvh] shrink-0';

  const activePowerLabel = showingIhc
    ? `IHC · ${activeIhcSlide?.stain ?? 'IHC'}`
    : activeHeSlide
      ? `H&E · ${getHePowerLabel(activeHeSlide)}`
      : 'H&E Slide';

  const effectiveBadgeScale = canInteractWithImage ? displayScale : MIN_SCALE;

  return (
    <section
      ref={viewerRootRef}
      aria-label="Histology slide viewer"
      data-testid="slide-viewer-root"
      data-fullscreen={isFullscreen ? 'true' : 'false'}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className={`${containerSizeClass} w-full select-none overflow-hidden border-b border-[#2A2D34] bg-[#121316] outline-none`}
    >
      {/* Interactive slide stage */}
      <div
        ref={viewportRef}
        data-testid="slide-viewport"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onLostPointerCapture={(e) => finishPointer(e, true)}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        style={{ touchAction: 'none' }}
        className={`relative h-full w-full overflow-hidden bg-[#121316] ${
          canInteractWithImage
            ? isZoomed
              ? 'cursor-grab active:cursor-grabbing'
              : 'cursor-zoom-in'
            : ''
        }`}
      >
        {loadingPack && !currentSlide ? (
          <div
            data-testid="slide-loading-state"
            className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
          >
            <div className="h-10 w-10 animate-pulse rounded-full border border-[#2A2D34] bg-[#1A1C20]" />
            <p className="text-sm font-medium text-[#E5E7EB]">
              Loading {categoryLabel} pack…
            </p>
            <p className="text-xs text-[#9CA3AF]">
              Checking local cache and network availability.
            </p>
          </div>
        ) : emptyReason === 'empty-filter' ? (
          <div
            data-testid="slide-empty-filter-state"
            className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
          >
            <div className="max-w-md space-y-2 rounded-xl border border-[#2A2D34] bg-[#1A1C20] p-5">
              <p className="text-sm font-semibold text-[#E5E7EB]">
                No {difficultyLabel} cases in {categoryLabel}
              </p>
              <p className="text-xs text-[#9CA3AF]">
                This category currently has no cases matching the selected difficulty filter.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={onShowAllDifficulty}
                  className="rounded-md bg-[#E5E7EB] px-3 py-1.5 text-xs font-semibold text-[#121316] hover:bg-white"
                >
                  Show All Cases
                </button>
                <button
                  type="button"
                  onClick={onOpenCategoryMap}
                  className="rounded-md border border-[#2A2D34] bg-[#121316] px-3 py-1.5 text-xs font-medium text-[#E5E7EB] hover:border-[#4B5563]"
                >
                  Switch Category
                </button>
              </div>
            </div>
          </div>
        ) : emptyReason === 'no-pack' || !currentSlide ? (
          <div
            data-testid="slide-empty-pack-state"
            className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
          >
            <div className="max-w-md space-y-2 rounded-xl border border-[#2A2D34] bg-[#1A1C20] p-5">
              <p className="text-sm font-semibold text-[#E5E7EB]">
                {categoryLabel} pack unavailable offline
              </p>
              <p className="text-xs text-[#9CA3AF]">
                {packError
                  ? packError
                  : 'This category pack has not been cached or published yet.'}
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={onRetryPack}
                  className="rounded-md bg-[#E5E7EB] px-3 py-1.5 text-xs font-semibold text-[#121316] hover:bg-white"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={onOpenCategoryMap}
                  className="rounded-md border border-[#2A2D34] bg-[#121316] px-3 py-1.5 text-xs font-medium text-[#E5E7EB] hover:border-[#4B5563]"
                >
                  Category Map
                </button>
              </div>
            </div>
          </div>
        ) : hasImageError ? (
          <div
            data-testid="slide-image-error-state"
            className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
          >
            <div className="max-w-sm space-y-2 rounded-xl border border-[#2A2D34] bg-[#1A1C20] p-5">
              <p className="text-sm font-semibold text-[#E5E7EB]">
                Slide image unavailable
              </p>
              <p className="text-xs text-[#9CA3AF]">
                Could not load {activePowerLabel}. Verify network connectivity or cache this
                category for offline use.
              </p>
              <button
                type="button"
                onClick={() => {
                  setImageFailure(null);
                  setRetryAttempt((n) => n + 1);
                }}
                className="rounded-md border border-[#3B404A] bg-[#22252B] px-3 py-1.5 text-xs font-medium text-[#E5E7EB] hover:bg-[#2C3038]"
              >
                Retry Image
              </button>
            </div>
          </div>
        ) : (
          <div
            ref={stageRef}
            data-testid="slide-transform-layer"
            style={{ transformOrigin: '0 0' }}
            className="pointer-events-none h-full w-full will-change-transform"
          >
            <img
              key={`${resolvedSlideUrl}:${retryAttempt}`}
              src={resolvedSlideUrl}
              alt={
                showingIhc
                  ? `Immunohistochemistry slide stained for ${activeIhcSlide?.stain ?? 'IHC'}`
                  : `H&E breast histology slide (${getHePowerLabel(currentSlide as HeSlide)})`
              }
              width={currentSlide.width}
              height={currentSlide.height}
              draggable={false}
              decoding="async"
              onError={() =>
                setImageFailure({ url: resolvedSlideUrl, attempt: retryAttempt })
              }
              className="pointer-events-none h-full w-full object-contain select-none"
            />
          </div>
        )}
      </div>

      {/* Non-blocking HUD overlay container */}
      <div
        data-testid="slide-hud-overlay"
        className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between p-2 sm:p-3"
      >
        {/* Top HUD row */}
        <div className="flex items-start justify-between gap-1.5 sm:gap-2">
          <div className="pointer-events-auto flex flex-wrap items-center gap-1 sm:gap-1.5">
            <span
              data-testid="active-slide-badge"
              className="inline-flex h-7 items-center rounded-md border border-[#2A2D34] bg-[#1A1C20]/90 px-2 text-[11px] font-medium whitespace-nowrap text-[#E5E7EB] backdrop-blur-xs sm:px-2.5 sm:text-xs"
            >
              {activePowerLabel}
            </span>
            {showingIhc && (
              <button
                type="button"
                onClick={onReturnToHe}
                className="inline-flex h-7 items-center rounded-md border border-[#3B404A] bg-[#E5E7EB] px-2.5 text-xs font-semibold text-[#121316] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
              >
                Back to H&amp;E
              </button>
            )}
          </div>

          {currentSlide && (
            <div className="pointer-events-auto flex items-center gap-1 rounded-md border border-[#2A2D34] bg-[#1A1C20]/90 p-0.5 backdrop-blur-xs">
              <span
                data-testid="zoom-indicator"
                aria-label={`Current zoom ${formatScaleBadge(effectiveBadgeScale)}`}
                className="px-2 text-xs font-semibold tabular-nums text-[#E5E7EB]"
              >
                {formatScaleBadge(effectiveBadgeScale)}
              </span>
              <button
                type="button"
                disabled={!canInteractWithImage}
                onClick={() => handleZoomByFactor(1 / ZOOM_STEP_FACTOR)}
                aria-label="Zoom out"
                className="inline-flex h-7 w-7 items-center justify-center rounded text-sm font-semibold text-[#E5E7EB] hover:bg-[#2A2D34] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
              >
                −
              </button>
              <button
                type="button"
                disabled={!canInteractWithImage}
                onClick={() => handleZoomByFactor(ZOOM_STEP_FACTOR)}
                aria-label="Zoom in"
                className="inline-flex h-7 w-7 items-center justify-center rounded text-sm font-semibold text-[#E5E7EB] hover:bg-[#2A2D34] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
              >
                +
              </button>
              <button
                type="button"
                disabled={!canInteractWithImage}
                onClick={handleResetZoom}
                aria-label="Reset zoom"
                className="inline-flex h-7 items-center rounded px-2 text-xs font-medium text-[#9CA3AF] hover:bg-[#2A2D34] hover:text-[#E5E7EB] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() =>
                  setAttributionOpenKey((prev) =>
                    prev === slideStageKey ? null : slideStageKey,
                  )
                }
                aria-label="Slide attribution and license"
                aria-expanded={showAttribution}
                className={`inline-flex h-7 w-7 items-center justify-center rounded text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB] ${
                  showAttribution
                    ? 'bg-[#E5E7EB] text-[#121316]'
                    : 'text-[#9CA3AF] hover:bg-[#2A2D34] hover:text-[#E5E7EB]'
                }`}
              >
                i
              </button>
              <button
                type="button"
                onClick={() => void handleToggleFullscreen()}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                aria-pressed={isFullscreen}
                className="inline-flex h-7 items-center rounded px-2 text-xs font-medium text-[#E5E7EB] hover:bg-[#2A2D34] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
              >
                {isFullscreen ? 'Exit' : 'Full'}
              </button>
            </div>
          )}
        </div>

        {/* Attribution popover (spoiler-free) */}
        {showAttribution && currentSlide && (
          <div
            role="dialog"
            aria-label="Slide attribution"
            data-testid="attribution-popover"
            className="pointer-events-auto ml-auto mt-2 w-full max-w-xs rounded-lg border border-[#2A2D34] bg-[#1A1C20]/95 p-3 text-xs shadow-xl backdrop-blur-sm"
          >
            <div className="flex items-center justify-between gap-2 pb-1.5">
              <span className="font-semibold text-[#E5E7EB]">
                Slide Attribution &amp; License
              </span>
              <button
                type="button"
                onClick={() => setAttributionOpenKey(null)}
                aria-label="Close attribution"
                className="rounded px-1.5 py-0.5 text-[#9CA3AF] hover:bg-[#2A2D34] hover:text-[#E5E7EB]"
              >
                ×
              </button>
            </div>
            <dl className="space-y-1 text-[#9CA3AF]">
              <div>
                <dt className="inline font-medium text-[#E5E7EB]">Attribution: </dt>
                <dd className="inline">{currentSlide.attribution}</dd>
              </div>
              <div>
                <dt className="inline font-medium text-[#E5E7EB]">License: </dt>
                <dd className="inline">{currentSlide.license}</dd>
              </div>
              {isSafeExternalHttpUrl(currentSlide.sourceUrl) && (
                <div className="pt-1">
                  <a
                    href={currentSlide.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-[#E5E7EB] underline decoration-[#4B5563] underline-offset-2 hover:decoration-[#E5E7EB]"
                  >
                    Open original image source
                  </a>
                </div>
              )}
            </dl>
          </div>
        )}

        {/* Bottom HUD row: H&E power selector tabs */}
        <div className="mt-auto flex items-end justify-between gap-2 pt-2">
          {heSlides.length > 0 && (
            <div
              role="tablist"
              aria-label="H&E magnification power"
              className="pointer-events-auto inline-flex flex-wrap items-center gap-1 rounded-lg border border-[#2A2D34] bg-[#1A1C20]/90 p-1 backdrop-blur-xs"
            >
              {heSlides.map((slide, idx) => {
                const isSelected = !showingIhc && idx === activeHeIndex;
                return (
                  <button
                    key={`${slide.power}-${idx}-${slide.url}`}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => handleSelectPower(idx)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB] ${
                      isSelected
                        ? 'bg-[#E5E7EB] text-[#121316]'
                        : 'text-[#9CA3AF] hover:bg-[#2A2D34] hover:text-[#E5E7EB]'
                    }`}
                  >
                    {getHePowerLabel(slide)}
                  </button>
                );
              })}
            </div>
          )}

          {canInteractWithImage && isZoomed ? (
            <span
              data-testid="zoom-pan-hint"
              className="pointer-events-none inline-flex items-center rounded border border-[#2A2D34] bg-[#1A1C20]/85 px-2 py-1 text-[11px] whitespace-nowrap text-[#9CA3AF] backdrop-blur-xs"
            >
              Drag to pan
            </span>
          ) : canInteractWithImage && !isZoomed && heSlides.length > 1 ? (
            <span className="pointer-events-none hidden rounded border border-[#2A2D34] bg-[#1A1C20]/80 px-2 py-1 text-[11px] text-[#9CA3AF] sm:inline-block">
              Double-tap / pinch to zoom · ←/→ switch power
            </span>
          ) : null}
        </div>
      </div>
    </section>
  );
}
