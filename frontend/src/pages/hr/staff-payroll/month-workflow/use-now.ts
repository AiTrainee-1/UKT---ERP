import { useEffect, useState } from "react";

/** The current time, ticking every `everyMs` while `on` (the payment-pending timers of Staff and Production payroll). */
export function useNow(on: boolean, everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), everyMs);
    return () => window.clearInterval(timer);
  }, [on, everyMs]);
  return now;
}
