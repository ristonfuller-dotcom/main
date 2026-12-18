// Settings > Connected apps: apps like Claude that someone allowed to read
// Job Manager, with a button to cut each one off.
import { canWriteList, listConnections } from "@/lib/mcp/oauth";
import { date } from "@/lib/format";
import type { Profile } from "@/lib/types";
import { disconnectApp } from "./connected-apps-actions";

export async function ConnectedApps({ me }: { me: Profile }) {
  if (process.env.PM_LOCAL !== "1") return null;
  const isOwner = me.role === "owner";
  const all = await listConnections();
  const shown = isOwner ? all : all.filter((c) => c.user_id === me.id);
  return (
    <section className="card stack" id="connected-apps">
      <h2 style={{ margin: 0 }}>Connected apps</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Apps that can use Job Manager for someone on the team, like Claude. They can read the list, jobs, schedules and
        daily logs. One marked &quot;Read and list&quot; can also add items to the shared list, mark them done and move them; none
        can delete anything or change schedules, money, bills or subs. Disconnect one and it stops working right away.
      </p>
      {shown.length === 0 ? (
        <p className="small" style={{ margin: 0 }}>Nothing connected.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>App</th>
                {isOwner ? <th>For</th> : null}
                <th>Can</th>
                <th>Connected</th>
                <th>Last used</th>
                <th>Calls, last 7 days</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id}>
                  <td>{c.app}</td>
                  {isOwner ? <td>{c.person}</td> : null}
                  <td>{canWriteList(c.scope) ? "Read and list" : "Read"}</td>
                  <td>{date(c.created_at)}</td>
                  <td>{c.last_used_at ? date(c.last_used_at) : "Not yet"}</td>
                  <td>{c.calls_7d}</td>
                  <td>
                    <form action={disconnectApp}>
                      <input type="hidden" name="id" value={c.id} />
                      <button className="btn small danger">Disconnect</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
