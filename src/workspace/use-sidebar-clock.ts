import { useEffect, useState } from "react";

/** The current date, refreshed at local midnight so day groups stay correct. */
export function useToday() {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const midnight = new Date(today);
    midnight.setHours(24, 0, 0, 0);
    const timer = window.setTimeout(
      () => setToday(new Date()),
      Math.max(0, midnight.getTime() - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [today]);
  return today;
}

/** True while Shift is held outside text fields, so capitalization never toggles delete icons. */
export function useShiftHeld() {
  const [shiftHeld, setShiftHeld] = useState(false);
  useEffect(() => {
    const syncShift = (event: KeyboardEvent) =>
      setShiftHeld(
        event.shiftKey &&
          !(
            event.target instanceof HTMLElement &&
            event.target.closest("input, textarea, [contenteditable]")
          ),
      );
    const resetShift = () => setShiftHeld(false);
    window.addEventListener("keydown", syncShift, true);
    window.addEventListener("keyup", syncShift, true);
    window.addEventListener("blur", resetShift);
    return () => {
      window.removeEventListener("keydown", syncShift, true);
      window.removeEventListener("keyup", syncShift, true);
      window.removeEventListener("blur", resetShift);
    };
  }, []);
  return shiftHeld;
}
