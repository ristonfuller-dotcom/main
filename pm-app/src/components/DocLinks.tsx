import type { DocLink } from "@/lib/files";

/** Links that open uploaded invoice PDFs in a new tab. */
export function DocLinks({ docs }: { docs?: DocLink[] }) {
  if (!docs?.length) return null;
  return (
    <div className="small">
      {docs.map((d) => (
        <a key={d.id} href={d.href ?? `/files/${d.id}`} target="_blank" rel="noopener noreferrer" style={{ marginRight: 8 }}>
          📄 {d.file_name}
        </a>
      ))}
    </div>
  );
}

