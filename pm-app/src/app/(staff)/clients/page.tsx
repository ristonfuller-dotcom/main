import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import type { Client } from "@/lib/types";
import { createClientRecord } from "./actions";

export const metadata = { title: "Clients" };

export default async function ClientsPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data } = await supabase.from("clients").select("*").order("name");
  const clients = (data ?? []) as Client[];
  return (
    <>
      <div className="page-head">
        <h1>Clients</h1>
      </div>
      {error ? <p className="error">{error}</p> : null}
      <div className="card table-wrap">
        {clients.length === 0 ? (
          <p className="muted">No clients yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Phone</th>
              </tr>
            </thead>
            <tbody>
              {clients.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link href={`/clients/${c.id}`}>{c.name}</Link>
                  </td>
                  <td>{c.email ?? <span className="muted">—</span>}</td>
                  <td>{c.phone ?? <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <form action={createClientRecord} className="card stack">
        <h2>Add a client</h2>
        <div className="form-grid">
          <label>
            Name
            <input name="name" required />
          </label>
          <label>
            Email
            <input name="email" type="email" />
          </label>
          <label>
            Phone
            <input name="phone" type="tel" />
          </label>
          <label className="wide">
            Mailing address
            <input name="address" />
          </label>
        </div>
        <p className="small muted">
          The client signs in with this email to see and sign their estimates. No email, no login.
        </p>
        <div>
          <button className="btn primary">Add client</button>
        </div>
      </form>
    </>
  );
}
