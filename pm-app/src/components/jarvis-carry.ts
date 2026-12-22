// Jarvis keeps talking when the owner changes page (owner's ask, Dec 22, 2026).
// The Today card hands its playing answer here when it unmounts; the staff layout's
// JarvisCarryBar shows it with a Stop button. Only one voice at a time: a new answer,
// the briefing or Stop ends the carried one.

type Listener = (el: HTMLAudioElement | null) => void;

let carried: HTMLAudioElement | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l(carried);
}

/** Keep this answer playing after its page is gone. Ignored if it has already stopped. */
export function carryOn(el: HTMLAudioElement | null) {
  if (!el || el.paused || el.ended) return;
  if (carried && carried !== el) carried.pause();
  carried = el;
  const clear = () => {
    if (carried !== el) return;
    carried = null;
    emit();
  };
  el.addEventListener("ended", clear, { once: true });
  el.addEventListener("pause", clear, { once: true });
  el.addEventListener("error", clear, { once: true });
  emit();
}

/** Stop whatever Jarvis is still saying from another page. */
export function stopCarried() {
  const el = carried;
  carried = null;
  el?.pause();
  emit();
}

export function carriedNow() {
  return carried;
}

export function onCarry(l: Listener) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
