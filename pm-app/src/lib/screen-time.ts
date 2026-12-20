/**
 * Counts the seconds a page is on screen. The time since the last change is
 * added using the state it was in (shown or hidden), so switching tabs never
 * throws away the time just spent looking.
 */
export class ScreenTimer {
  private seconds = 0;
  private since: number;
  constructor(
    private shown: boolean,
    private now: () => number = Date.now,
  ) {
    this.since = now();
  }
  private count() {
    const t = this.now();
    if (this.shown) this.seconds += (t - this.since) / 1000;
    this.since = t;
  }
  /** The page was shown or hidden. */
  setShown(shown: boolean) {
    this.count();
    this.shown = shown;
  }
  /** Seconds on screen since the last take (whole seconds; leftovers carry over). */
  take(): number {
    this.count();
    const whole = Math.floor(this.seconds);
    this.seconds -= whole;
    return whole;
  }
}
