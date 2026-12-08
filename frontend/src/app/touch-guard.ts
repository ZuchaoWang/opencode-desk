// iOS Safari does not apply `overscroll-behavior` to the document (WebKit bug
// 275947), so a vertical drag on the shell outside a scroll area, or past the
// end of one, still rubber-bands the page or starts pull-to-refresh even
// though the CSS asks it not to. This cancels the default of exactly those
// gestures. A drag that a scroll area can still take is left alone, and so are
// pinch and mostly horizontal gestures (the browser's own back swipe).
//
// The structure follows the touch guard browsers' modal code uses for the same
// bug: a non-passive listener on the document, a check whether the touch
// started inside a scroll area, and a boundary check while the area scrolls.

interface Gesture {
  // The nearest box under the finger that can scroll vertically, or null.
  scroller: HTMLElement | null;
  startX: number;
  startY: number;
  lastY: number;
}

let gesture: Gesture | null = null;

// The nearest ancestor that scrolls vertically because its content overflows
// it. Walks from the touch's target up to the document.
function verticalScroller(target: EventTarget | null): HTMLElement | null {
  for (
    let node = target instanceof Element ? target : null;
    node !== null;
    node = node.parentElement
  ) {
    if (!(node instanceof HTMLElement)) continue;
    const { overflowY } = getComputedStyle(node);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    if (node.scrollHeight > node.clientHeight + 1) return node;
  }
  return null;
}

function verticalOverflow(node: HTMLElement): boolean {
  const { overflowY } = getComputedStyle(node);
  return overflowY === "auto" || overflowY === "scroll";
}

// Whether the page is magnified. A zoomed reader pans the visual viewport,
// which is also the overscroll effect the page suppresses at normal zoom, so
// the guard and the root CSS leave that pan alone.
function isZoomed(): boolean {
  return window.visualViewport !== null && window.visualViewport.scale > 1.01;
}

// Marks the document while the page is magnified, so the root CSS can give a
// zoomed reader back the pan that `overscroll-behavior: none` would remove.
// Runs on every signed-in and signed-out page, because the root rule is
// global. While magnified it checks each frame, because a zoom-out does not
// always send a resize or a scroll.
export function installZoomWatcher(): () => void {
  const viewport = window.visualViewport;
  if (viewport === null) return () => {};
  let frame = 0;

  const mark = (value: boolean) => {
    if (value) {
      document.documentElement.dataset.zoomed = "true";
      document.body.dataset.zoomed = "true";
    } else {
      delete document.documentElement.dataset.zoomed;
      delete document.body.dataset.zoomed;
    }
  };

  const tick = () => {
    if (viewport.scale > 1.01) {
      mark(true);
      frame = requestAnimationFrame(tick);
    } else {
      frame = 0;
      mark(false);
    }
  };

  const apply = () => {
    if (viewport.scale > 1.01) {
      mark(true);
      if (frame === 0) frame = requestAnimationFrame(tick);
    } else {
      if (frame !== 0) cancelAnimationFrame(frame);
      frame = 0;
      mark(false);
    }
  };

  apply();
  viewport.addEventListener("resize", apply);
  viewport.addEventListener("scroll", apply);
  return () => {
    if (frame !== 0) cancelAnimationFrame(frame);
    viewport.removeEventListener("resize", apply);
    viewport.removeEventListener("scroll", apply);
    mark(false);
  };
}

// Whether the page runs as the installed app rather than a browser tab. iOS
// reports it as `navigator.standalone`; other browsers use the display-mode
// media query.
function isStandaloneApp(): boolean {
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone;
  return standalone === true || window.matchMedia("(display-mode: standalone)").matches;
}

// The installed app turns zoom off. The viewport meta states the limit for
// browsers that honor it, `touch-action` on the root removes pinch and
// double-tap, and Safari's own gesture events are the only reliable route on
// iOS, which has ignored the viewport limits since iOS 10. A browser tab is
// left alone: it keeps zoom, and the watcher above lets a zoomed reader pan.
export function installStandaloneZoomBlock(): () => void {
  if (!isStandaloneApp()) return () => {};

  const root = document.documentElement;
  root.dataset.standalone = "true";
  const meta = document.querySelector('meta[name="viewport"]');
  const previous = meta?.getAttribute("content") ?? null;
  meta?.setAttribute(
    "content",
    "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no",
  );

  const block = (event: Event) => {
    event.preventDefault();
  };
  document.addEventListener("gesturestart", block, { passive: false });
  document.addEventListener("gesturechange", block, { passive: false });

  return () => {
    document.removeEventListener("gesturestart", block);
    document.removeEventListener("gesturechange", block);
    delete root.dataset.standalone;
    if (meta !== null && previous !== null) meta.setAttribute("content", previous);
  };
}

export function installTouchGuard(): () => void {
  const onStart = (event: TouchEvent) => {
    // A second finger is a pinch or a gesture the page does not own.
    if (event.touches.length !== 1) {
      gesture = null;
      return;
    }
    const touch = event.touches[0];
    if (touch === undefined) {
      gesture = null;
      return;
    }
    gesture = {
      scroller: verticalScroller(event.target),
      startX: touch.clientX,
      startY: touch.clientY,
      lastY: touch.clientY,
    };
  };

  const onMove = (event: TouchEvent) => {
    if (gesture === null || event.touches.length !== 1 || !event.cancelable) return;
    const touch = event.touches[0];
    if (touch === undefined) return;
    const dy = touch.clientY - gesture.lastY;
    gesture.lastY = touch.clientY;

    // A magnified page pans the visual viewport on a one-finger drag. That
    // pan is the reader's, not the page drag this guard exists to stop.
    if (isZoomed()) return;

    // Mostly horizontal: a horizontal scroll area or the back swipe, neither
    // of which moves the page vertically.
    if (Math.abs(touch.clientX - gesture.startX) > Math.abs(touch.clientY - gesture.startY)) return;

    const scroller = gesture.scroller;
    if (scroller === null || !verticalOverflow(scroller)) {
      // Nothing under the finger scrolls this way: the page would move.
      event.preventDefault();
      return;
    }

    const atTop = scroller.scrollTop <= 0;
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    if ((atTop && dy > 0) || (atEnd && dy < 0)) event.preventDefault();
  };

  document.addEventListener("touchstart", onStart, { passive: true });
  document.addEventListener("touchmove", onMove, { passive: false });

  return () => {
    gesture = null;
    document.removeEventListener("touchstart", onStart);
    document.removeEventListener("touchmove", onMove);
  };
}
