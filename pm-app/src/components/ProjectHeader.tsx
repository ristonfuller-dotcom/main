import Link from "next/link";
import { ProjectTabs } from "@/app/(staff)/projects/[id]/ProjectTabs";

type Tab = Parameters<typeof ProjectTabs>[0]["active"];

export function ProjectHeader({ id, name, title, active, error, ok, actions }: { id: string; name: string; title: string; active: Tab; error?: string; ok?: string; actions?: React.ReactNode }) {
  return (
    <>
      <div className="crumbs no-print">
        <Link href="/projects">Projects</Link> / <Link href={`/projects/${id}`}>{name}</Link>
      </div>
      <div className="page-head">
        <h1>{title}</h1>
        {actions}
      </div>
      <ProjectTabs id={id} active={active} />
      {error && <p className="error">{error}</p>}
      {ok && <p className="success">{ok}</p>}
    </>
  );
}
