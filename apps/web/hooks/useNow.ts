"use client";

import { useEffect, useState } from "react";

/** The time now, kept up to date: what a page says about a deadline has to change while it stays open. */
export function useNow(everyMs = 10_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}
