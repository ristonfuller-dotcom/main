// Runs once when the server starts. The reminder timer lives in
// instrumentation-node.ts (Node only).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // The host (Railway) runs on UTC. Use the business's time zone so dates
    // like "today" and "paid on" match Alaska.
    process.env.TZ ||= process.env.APP_TIME_ZONE || "America/Anchorage";
    const { startReminderTimer } = await import("./instrumentation-node");
    startReminderTimer();
  }
}
