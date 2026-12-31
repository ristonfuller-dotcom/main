// Online, run the daily reminder round every hour (bid-due reminders,
// paperwork about to expire), so subs get them even on days nobody opens the
// app. Each reminder goes out once. Then look at new mail for whoever connected Outlook.
export function startReminderTimer() {
  if (process.env.PM_LOCAL !== "1" || process.env.PM_ONLINE !== "1") return;
  const tick = async () => {
    try {
      const { runDailyChecks } = await import("./lib/sub-emails");
      await runDailyChecks();
    } catch (e) {
      console.error("[mail] reminder round failed:", e);
    }
    try {
      const { checkAllMailboxes } = await import("./lib/outlook-check");
      await checkAllMailboxes();
    } catch (e) {
      console.error("[outlook] hourly check failed:", (e as Error).name);
    }
  };
  setTimeout(tick, 2 * 60 * 1000);
  setInterval(tick, 60 * 60 * 1000);
}
