import { startViewAs } from "@/app/view-as/actions";
import { previewAvailable } from "@/lib/preview";

/** Owner only: one click to see the sub portal or owner portal the way this sub or client sees it. */
export function ViewAsButton({ kind, id, label }: { kind: "sub" | "client"; id: string; label: string }) {
  if (!previewAvailable()) return null;
  return (
    <form action={startViewAs}>
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="id" value={id} />
      <button className="btn">{label}</button>
    </form>
  );
}
