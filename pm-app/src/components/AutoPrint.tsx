"use client";

import { useEffect } from "react";

/** Opens the print window (where "Save as PDF" is a choice) once the page has loaded. */
export function AutoPrint() {
  useEffect(() => {
    const t = setTimeout(() => window.print(), 400);
    return () => clearTimeout(t);
  }, []);
  return null;
}
