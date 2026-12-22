"use client";

import { useEffect, useState } from "react";
import { carriedNow, onCarry, stopCarried } from "./jarvis-carry";
import { JarvisOrb } from "./JarvisOrb";

/** While Jarvis is still answering from another page: a slim bar with Stop. */
export function JarvisCarryBar() {
  const [el, setEl] = useState<HTMLAudioElement | null>(null);
  useEffect(() => {
    setEl(carriedNow());
    return onCarry(setEl);
  }, []);
  if (!el) return null;
  return (
    <div className="jv-carry" role="status" aria-live="polite">
      <JarvisOrb state="speaking" audio={el} size={28} />
      <span className="jv-carry-text">Jarvis is still talking</span>
      <button type="button" className="jv-sq is-gold" onClick={stopCarried}>
        Stop
      </button>
    </div>
  );
}
