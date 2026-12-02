import { useEffect, useState } from "react";

// A coarse clock for running durations. It ticks once a second while `active`
// and freezes otherwise, so a completed tool row keeps showing its real
// duration instead of growing.
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  return now;
}
