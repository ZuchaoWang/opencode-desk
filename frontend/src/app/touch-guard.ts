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
