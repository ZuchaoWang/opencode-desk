import { useEffect, useState } from "react";

// A coarse clock for running durations. While `active` it ticks every
// `intervalMs` (once a second unless said otherwise) and freezes otherwise,
// so a completed tool row keeps showing its real duration instead of growing.
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);

  return now;
}
