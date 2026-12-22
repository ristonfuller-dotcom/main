// One Jarvis voice at a time. Everything that makes Jarvis (or his music) heard takes the
// floor first: the morning greeting, the briefing and answers. Taking it stops whoever had
// it, in this tab or any other tab of this browser. Things that start on their own (the
// greeting, the briefing) check floorTaken() first and never talk over anyone.

type Holder = { stop: () => void };
let holder: Holder | null = null;
let beat: number | null = null;
/** When another tab last took the floor: its saved mark can reach this tab a moment later. */
let otherTook = 0;

const KEY = "jm_jarvis_floor"; // "<tab id>:<time>", refreshed while this tab has the floor
const ME = Math.random().toString(36).slice(2);
const BEAT_MS = 1500;
/** Another tab that closed mid-sentence counts as talking for this long. */
const GONE_MS = 5000;

const channel = typeof window !== "undefined" && "BroadcastChannel" in window ? new BroadcastChannel(KEY) : null;
if (channel)
  channel.onmessage = (e) => {
    if (e.data === ME) return;
    otherTook = Date.now();
    drop();
  };
if (typeof window !== "undefined") window.addEventListener("pagehide", () => holder && clearMark());

function mark() {
  try {
    window.localStorage.setItem(KEY, `${ME}:${Date.now()}`);
  } catch {}
}
function clearMark() {
  try {
    if (window.localStorage.getItem(KEY)?.startsWith(`${ME}:`)) window.localStorage.removeItem(KEY);
  } catch {}
}
function stopBeat() {
  if (beat != null) window.clearInterval(beat);
  beat = null;
}
/** Another tab is talking now: stop whoever has the floor here. */
function drop() {
  const old = holder;
  holder = null;
  stopBeat();
  old?.stop();
}

/** Start talking: stops anyone else first. Returns what to call when done (safe to call twice). */
export function takeFloor(stop: () => void): () => void {
  const mine: Holder = { stop };
  const old = holder;
  // Set before the old one stops, so whatever follows it sees the floor as taken.
  holder = mine;
  mark();
  stopBeat();
  beat = window.setInterval(mark, BEAT_MS);
  channel?.postMessage(ME);
  old?.stop();
  return () => {
    if (holder !== mine) return;
    holder = null;
    stopBeat();
    clearMark();
  };
}

/** Is Jarvis talking, listening or playing music now, here or in another tab? */
export function floorTaken(): boolean {
  if (holder || Date.now() - otherTook < 1000) return true;
  try {
    const [id, at] = (window.localStorage.getItem(KEY) ?? "").split(":");
    return Boolean(id) && id !== ME && Date.now() - Number(at) < GONE_MS;
  } catch {
    return false;
  }
}
