import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PROJECT_STATUS_LABEL, money, type ProjectStatus } from "@/lib/format";
import type { Client, Contact } from "@/lib/types";
import { addContact, deleteContact, updateClientRecord } from "../actions";
import { InviteOwner } from "./InviteOwner";
import { ViewAsButton } from "@/components/ViewAsButton";
import { requireStaff } from "@/lib/auth";

export default async function ClientPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const { id } = await params;
  const { saved, error } = await searchParams;
  const me = await requireStaff();
  const supabase = await createClient();
  const { data } = await supabase.from("clients").select("*").eq("id", id).maybeSingle();
  if (!data) notFound();
  const c = data as Client;
  const [{ data: contacts }, { data: projects }, { data: logins }] = await Promise.all([
    supabase.from("contacts").select("*").eq("client_id", id).order("created_at"),
    supabase
      .from("projects")
      .select("id, number, name, status, contract_price")
      .eq("client_id", id)
      .order("created_at", { ascending: false }),
    supabase.from("profiles").select("id, email").eq("client_id", id),
  ]);
  const hasLogin = (logins ?? []).length > 0;

  return (
    <>
      <div className="crumbs">
        <Link href="/clients">Clients</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{c.name}</h1>
          <p className="small muted">
            {c.email
              ? hasLogin
                ? `Has signed in as ${c.email}.`
                : `Can sign in with ${c.email} (has not yet).`
              : "Add an email so this client can sign in and sign estimates."}
          </p>
        </div>
        <div className="row">
          {me.role === "owner" && <ViewAsButton kind="client" id={c.id} label="See their owner portal" />}
          <Link className="btn primary" href={`/projects/new?client=${c.id}`}>
            New project for {c.name}
          </Link>
        </div>
      </div>
      {saved ? <p className="success">Saved.</p> : null}
      {error ? <p className="error">{error}</p> : null}

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Owner portal</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Where {c.name} signs their contract and change orders, and sees invoices, the schedule, selections and the files you share.
          Never your costs, subs or sub prices.
        </p>
        <InviteOwner clientId={c.id} again={hasLogin} />
      </section>

      <section className="card">
        <h2>Projects</h2>
        {(projects ?? []).length === 0 ? (
          <p className="muted">No projects yet.</p>
        ) : (
          <table>
            <tbody>
              {(projects ?? []).map((p) => (
                <tr key={p.id}>
                  <td className="muted">#{p.number}</td>
                  <td>
                    <Link href={`/projects/${p.id}`}>{p.name}</Link>
                  </td>
                  <td>
                    <span className={`badge ${p.status}`}>{PROJECT_STATUS_LABEL[p.status as ProjectStatus]}</span>
                  </td>
                  <td className="num">{money(p.contract_price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <div className="grid-2">
        <form action={updateClientRecord} className="card stack">
          <h2>Details</h2>
          <input type="hidden" name="id" value={c.id} />
          <label>
            Name
            <input name="name" required defaultValue={c.name} />
          </label>
          <label>
            Email (used to sign in)
            <input name="email" type="email" defaultValue={c.email ?? ""} />
          </label>
          <label>
            Phone
            <input name="phone" type="tel" defaultValue={c.phone ?? ""} />
          </label>
          <label>
            Mailing address
            <input name="address" defaultValue={c.address ?? ""} />
          </label>
          <label>
            Notes
            <textarea name="notes" defaultValue={c.notes ?? ""} />
          </label>
          <div>
            <button className="btn primary">Save</button>
          </div>
        </form>

        <section className="card stack">
          <h2>Other contacts</h2>
          {((contacts ?? []) as Contact[]).map((ct) => (
            <div key={ct.id} className="row">
              <div>
                <strong>{ct.name}</strong> {ct.title ? <span className="muted">· {ct.title}</span> : null}
                <div className="small muted">{[ct.email, ct.phone].filter(Boolean).join(" · ")}</div>
              </div>
              <span className="spacer" />
              <form action={deleteContact}>
                <input type="hidden" name="id" value={ct.id} />
                <input type="hidden" name="client_id" value={c.id} />
                <button className="btn small danger">Remove</button>
              </form>
            </div>
          ))}
          <form action={addContact} className="form-grid">
            <input type="hidden" name="client_id" value={c.id} />
            <label>
              Name
              <input name="name" required />
            </label>
            <label>
              Role
              <input name="title" placeholder="Spouse, property manager…" />
            </label>
            <label>
              Email
              <input name="email" type="email" />
            </label>
            <label>
              Phone
              <input name="phone" type="tel" />
            </label>
            <div>
              <button className="btn">Add contact</button>
            </div>
          </form>
        </section>
      </div>
    </>
  );
}
