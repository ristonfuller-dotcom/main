// Runs once when the server starts. The host (Railway) runs on UTC; set the
// business's time zone so dates like "today" and "paid on" match Alaska.
export function register() {
  process.env.TZ ||= process.env.APP_TIME_ZONE || "America/Anchorage";
}
