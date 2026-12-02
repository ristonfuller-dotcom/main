// Online, run the daily reminder round every hour (bid-due reminders,
// paperwork about to expire), so subs get them even on days nobody opens the
// app. Each reminder goes out once.
export function startReminderTimer() {
  if (process.env.PM_LOCAL !== "1" || process.env.PM_ONLINE !== "1") return;
  const tick = async () => {
    try {
      const { runDailyChecks } = await import("./lib/sub-emails");
      await runDailyChecks();
    } catch (e) {
      console.error("[mail] reminder round failed:", e);
    }
  };
  setTimeout(tick, 2 * 60 * 1000);
  setInterval(tick, 60 * 60 * 1000);
}
