import { useEffect, useState } from "react";

/**
 * The viewer's time zone, for dates printed in a page. The server can't know it,
 * and the first browser render must print exactly what the server sent (or React
 * throws away the page: error 418), so this is "UTC" until the page has hydrated
 * and the viewer's own zone after that. Always pass it as `timeZone`: a date
 * formatted without one uses UTC on the server and the device's zone in the browser.
 */
export function useTimeZone() {
  const [tz, setTz] = useState("UTC");
  useEffect(() => {
    try {
      setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    } catch {
      /* keep UTC */
    }
  }, []);
  return tz;
}

/** "Dec 15, 2026" in the given zone. */
export function formatDay(iso: string, timeZone: string) {
  return new Date(iso).toLocaleDateString("en-US", { dateStyle: "medium", timeZone });
}
