// Runs once when the server starts. The reminder timer lives in
// instrumentation-node.ts (Node only).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startReminderTimer } = await import("./instrumentation-node");
    startReminderTimer();
  }
}
