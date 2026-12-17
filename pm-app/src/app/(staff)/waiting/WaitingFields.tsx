import type { WaitingItem } from "@/lib/waiting";

type Person = { id: string; name: string };
type Job = { id: string; name: string };

/** The boxes for one "Waiting on" item, used to add and to edit. */
export function WaitingFields({ item, people, jobs, defaultOwner, defaultJob }: { item?: WaitingItem; people: Person[]; jobs: Job[]; defaultOwner?: string; defaultJob?: string }) {
  return (
    <div className="form-grid">
      <label className="wide">
        What&apos;s needed
        <input name="title" required defaultValue={item?.title} placeholder="Send DNR the deed for 1204 N Hyer Spur" />
      </label>
      <label>
        Who has the ball (owner)
        <select name="owner_id" defaultValue={item ? item.owner_id ?? "" : defaultOwner ?? ""}>
          <option value="">Nobody yet</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label>
        Due
        <input type="date" name="due_date" defaultValue={item?.due_date ?? ""} />
      </label>
      <label>
        Job
        <select name="project_id" defaultValue={item ? item.project_id ?? "" : defaultJob ?? ""}>
          <option value="">General (no job)</option>
          {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
        </select>
      </label>
      <label>
        Who needs it
        <input name="waiting_for" defaultValue={item?.waiting_for ?? ""} placeholder="DNR water rights, Emily Martin" />
      </label>
      <label>
        Their phone or email
        <input name="contact" defaultValue={item?.contact ?? ""} placeholder="(907) 269-8620" />
      </label>
      <label>
        Link to the email or page
        <input name="link" type="url" defaultValue={item?.link ?? ""} placeholder="https://outlook.office365.com/..." />
      </label>
      <label className="wide">
        What it is, in plain words (so whoever gets it can act without asking)
        <textarea name="details" rows={3} defaultValue={item?.details ?? ""} placeholder="DNR won't process our water right application until they get a copy of the deed (or lease) showing we own the property." />
      </label>
    </div>
  );
}
