import { answerDates } from "@/app/sub/actions";
import type { DateAnswer } from "@/lib/task-answers";
import { dayRange } from "@/lib/task-answers";

export type AskTask = { id: string; name: string; start_date: string | null; end_date: string | null };

/** What the sub sees after they answer. */
export function DatesSaved({ dates }: { dates?: string }) {
  if (dates === "yes") return <p className="success">Thanks. You&apos;re confirmed for those dates.</p>;
  if (dates === "no") return <p className="success">Got it. The office can see those dates don&apos;t work for you.</p>;
  return null;
}

/** "The dates moved. You were confirmed for Mon, Jan 5." Null when they never answered. */
export function movedText(a: DateAnswer | null): string | null {
  if (!a) return null;
  return `The dates moved. ${a.can_make_it ? "You were confirmed for" : "You couldn't make"} ${dayRange(a.start_date, a.end_date)}.`;
}

/** The two buttons: one tap for yes, or "Can't make it" with an optional note. */
export function DateAsk({ task, back, only }: { task: AskTask; back: string; only?: "yes" | "no" }) {
  const hidden = (answer: string) => (
    <>
      <input type="hidden" name="task_id" value={task.id} />
      <input type="hidden" name="start_date" value={task.start_date ?? ""} />
      <input type="hidden" name="end_date" value={task.end_date ?? ""} />
      <input type="hidden" name="back" value={back} />
      <input type="hidden" name="answer" value={answer} />
    </>
  );
  return (
    <div className="date-ask">
      {only !== "no" && (
        <form action={answerDates}>
          {hidden("yes")}
          <button className="btn primary" aria-label={`Yes, I'll be there: ${task.name}`}>Yes, I&apos;ll be there</button>
        </form>
      )}
      {only !== "yes" && (
        <details>
          <summary className="btn" aria-label={`Can't make it: ${task.name}`}>Can&apos;t make it</summary>
          <form action={answerDates} className="stack">
            {hidden("no")}
            <label>When could you be there? (optional)<input name="note" maxLength={300} placeholder="e.g. Any day after the 12th" /></label>
            <div><button className="btn primary">Send</button></div>
          </form>
        </details>
      )}
    </div>
  );
}
