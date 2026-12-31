import { createClient } from "@/lib/supabase/server";
import { date, localDate } from "@/lib/format";

export const metadata = { title: "Photos and files" };

type Doc = { id: string; project_id: string; file_name: string; doc_kind: string; content_type: string; created_at: string };

export default async function PortalFiles() {
  const supabase = await createClient();
  // Row-level security: only files shared with this owner, on their own jobs.
  const [{ data: projects }, { data: docs }] = await Promise.all([
    supabase.from("projects").select("id, name").order("created_at", { ascending: false }),
    supabase
      .from("documents")
      .select("id, project_id, file_name, doc_kind, content_type, created_at")
      .eq("shared_with_client", true)
      .order("created_at", { ascending: false }),
  ]);
  const all = (docs ?? []) as Doc[];
  return (
    <>
      <h1>Photos and files</h1>
      {(projects ?? []).map((p) => {
        const mine = all.filter((d) => d.project_id === p.id);
        const photos = mine.filter((d) => d.content_type.startsWith("image/"));
        const files = mine.filter((d) => !d.content_type.startsWith("image/"));
        return (
          <section key={p.id as string} className="card stack">
            <h2 style={{ margin: 0 }}>{p.name as string}</h2>
            {mine.length === 0 ? <p className="muted" style={{ margin: 0 }}>Nothing shared yet.</p> : null}
            {photos.length ? (
              <div className="owner-photos">
                {photos.map((d) => (
                  <a key={d.id} href={`/files/${d.id}`} target="_blank" rel="noreferrer" className="owner-photo">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/files/${d.id}`} alt={`Job photo, ${date(localDate(d.created_at))}`} loading="lazy" />
                    <span className="small muted">{date(localDate(d.created_at))}</span>
                  </a>
                ))}
              </div>
            ) : null}
            {files.length ? (
              <table>
                <tbody>
                  {files.map((d) => (
                    <tr key={d.id}>
                      <td><a href={`/files/${d.id}`} target="_blank" rel="noreferrer">{d.file_name}</a></td>
                      <td className="right small muted">{date(localDate(d.created_at))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </section>
        );
      })}
    </>
  );
}
