import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { ROLE_WORD, duration, loadVisits, pageName, visitLength } from "@/lib/activity";

/** Owner's Today page: who else is on Job Manager right now. Hidden when nobody is. */
export async function OnNowStrip({ myId }: { myId: string }) {
  const supabase = await createClient();
  const visits = await loadVisits(supabase, { onNowOnly: true }).catch(() => []);
  const others = visits.filter((v) => v.user_id !== myId);
  if (!others.length) return null;
  return (
    <p className="notice small on-now">
      <strong>On now:</strong>{" "}
      {others.map((v, i) => (
        <span key={v.id}>
          {i ? " · " : ""}
          {v.name} ({ROLE_WORD[v.role] ?? v.role}, {duration(visitLength(v))}
          {v.current_page ? `, ${pageName({ title: v.current_page, path: "" })}` : ""})
        </span>
      ))}{" "}
      <Link href="/activity">See all</Link>
    </p>
  );
}
