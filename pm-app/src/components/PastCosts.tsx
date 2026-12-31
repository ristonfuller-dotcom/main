import Link from "next/link";
import { money } from "@/lib/format";
import type { PastCost } from "@/lib/plan-history";

/** What a trade cost on past jobs, to hold bids against. Staff pages only. */
export function PastCosts({ costs }: { costs: PastCost[] }) {
  if (!costs.length) return <p className="small muted" style={{ margin: 0 }}>No past job has costs for this trade.</p>;
  return (
    <div className="small past-costs">
      <strong>What this cost on past jobs</strong> <span className="muted">(only you and your staff see this)</span>
      <ul>
        {costs.map((c) => (
          <li key={c.jobId}>
            <Link href={`/projects/${c.jobId}/budget`}>{c.job}</Link> <span className="muted">({c.buildingType}{c.building ? ", still building: budget, or spent if higher" : ""})</span>
            {c.lines.map((l) => (
              <div key={l.name}>{l.name}: <strong>{money(l.amount)}</strong>{l.perSf != null ? `, ${money(l.perSf)}/sf` : ""}</div>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
