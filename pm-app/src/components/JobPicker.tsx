"use client";

/** Tap the job name under a list item to pick a job; it saves as soon as you pick. */
export function JobPicker({ action, id, value, jobs }: { action: (fd: FormData) => Promise<void>; id: string; value: string | null; jobs: { id: string; name: string }[] }) {
  return (
    <form action={action} className="job-pick">
      <input type="hidden" name="id" value={id} />
      <select name="project_id" aria-label="Job" defaultValue={value ?? ""} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
        <option value="">General (no job)</option>
        {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
      </select>
    </form>
  );
}
