import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { money } from "@/lib/format";
import { linePrice } from "@/lib/estimate-math";
import type { CatalogItem, CostCode, CostType } from "@/lib/types";
import { deleteCostCode, deleteCostType, deleteItem, saveCostCode, saveCostType, saveItem } from "./actions";

export const metadata = { title: "Price list" };

function ItemForm({
  item,
  codes,
  types,
  defaultMarkup,
}: {
  item?: CatalogItem;
  codes: CostCode[];
  types: CostType[];
  defaultMarkup: number;
}) {
  return (
    <form action={saveItem} className="card stack" id="item-form">
      <h2>{item ? `Edit ${item.name}` : "Add an item"}</h2>
      {item ? <input type="hidden" name="id" value={item.id} /> : null}
      <div className="form-grid">
        <label className="wide">
          Name
          <input name="name" required defaultValue={item?.name} />
        </label>
        <label>
          Cost code
          <select name="cost_code_id" defaultValue={item?.cost_code_id ?? ""}>
            <option value="">None</option>
            {codes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Cost type
          <select name="cost_type_id" defaultValue={item?.cost_type_id ?? ""}>
            <option value="">None</option>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Unit
          <input name="unit" defaultValue={item?.unit ?? "ea"} placeholder="ea, sf, lf, hr" />
        </label>
        <label>
          Your cost per unit ($)
          <input name="unit_cost" type="number" step="0.01" min="0" defaultValue={item?.unit_cost ?? 0} />
        </label>
        <label>
          Markup %
          <input name="markup_pct" type="number" step="0.01" defaultValue={item?.markup_pct ?? defaultMarkup} />
        </label>
        <label className="check" style={{ alignSelf: "end" }}>
          <input type="checkbox" name="taxable" defaultChecked={item?.taxable ?? false} /> Taxable
        </label>
        {item ? (
          <label className="check" style={{ alignSelf: "end" }}>
            <input type="hidden" name="active_present" value="1" />
            <input type="checkbox" name="active" defaultChecked={item.active} /> Show in estimates
          </label>
        ) : null}
        <label className="wide">
          Description (shows on the proposal)
          <textarea name="description" defaultValue={item?.description ?? ""} style={{ minHeight: "3rem" }} />
        </label>
      </div>
      <div className="row">
        <button className="btn primary">{item ? "Save item" : "Add item"}</button>
        {item ? (
          <Link className="btn" href="/catalog">
            Cancel
          </Link>
        ) : null}
      </div>
    </form>
  );
}

export default async function CatalogPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string; error?: string; q?: string }>;
}) {
  const { edit, error, q } = await searchParams;
  const supabase = await createClient();
  const [{ data: items }, { data: codes }, { data: types }, { data: settings }] = await Promise.all([
    supabase.from("catalog_items").select("*").order("name"),
    supabase.from("cost_codes").select("*").order("sort").order("code"),
    supabase.from("cost_types").select("*").order("sort").order("name"),
    supabase.from("company_settings").select("default_markup_pct").single(),
  ]);
  const allItems = (items ?? []) as CatalogItem[];
  const costCodes = (codes ?? []) as CostCode[];
  const costTypes = (types ?? []) as CostType[];
  const codeById = new Map(costCodes.map((c) => [c.id, c]));
  const typeById = new Map(costTypes.map((t) => [t.id, t]));
  const editing = edit ? allItems.find((i) => i.id === edit) : undefined;
  const needle = q?.trim().toLowerCase();
  const shown = needle
    ? allItems.filter((i) => `${i.name} ${i.description ?? ""}`.toLowerCase().includes(needle))
    : allItems;

  const groups = new Map<string, CatalogItem[]>();
  for (const i of shown) {
    const key = i.cost_code_id ?? "";
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  const orderedKeys = [...costCodes.map((c) => c.id), ""].filter((k) => groups.has(k));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Price list</h1>
          <p className="muted small">Your costs and markups. Estimates pull from here. Clients never see this page.</p>
        </div>
        <form className="row">
          <input name="q" placeholder="Search items" defaultValue={q ?? ""} />
          <button className="btn">Search</button>
        </form>
      </div>
      {error ? <p className="error">{error}</p> : null}

      {editing ? (
        <ItemForm item={editing} codes={costCodes} types={costTypes} defaultMarkup={Number(settings?.default_markup_pct ?? 20)} />
      ) : null}

      <div className="card table-wrap">
        {shown.length === 0 ? (
          <p className="muted">No items{needle ? " match that search" : " yet"}.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Type</th>
                <th>Unit</th>
                <th className="num">Cost</th>
                <th className="num">Markup</th>
                <th className="num">Price</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {orderedKeys.map((key) => {
                const code = codeById.get(key);
                return [
                  <tr key={`g-${key}`} className="group-row">
                    <td colSpan={7}>{code ? `${code.code} ${code.name}` : "No cost code"}</td>
                  </tr>,
                  ...(groups.get(key) ?? []).map((i) => (
                    <tr key={i.id} className={i.active ? "" : "dim"}>
                      <td>
                        {i.name}
                        {i.taxable ? <span className="badge" style={{ marginLeft: 6 }}>Taxable</span> : null}
                        {!i.active ? <span className="badge" style={{ marginLeft: 6 }}>Hidden</span> : null}
                        {i.description ? <div className="small muted">{i.description}</div> : null}
                      </td>
                      <td>{i.cost_type_id ? typeById.get(i.cost_type_id)?.name : "—"}</td>
                      <td>{i.unit}</td>
                      <td className="num">{money(i.unit_cost)}</td>
                      <td className="num">{Number(i.markup_pct)}%</td>
                      <td className="num">{money(linePrice({ quantity: 1, unit_cost: i.unit_cost, markup_pct: i.markup_pct }))}</td>
                      <td className="nowrap right">
                        <Link className="btn small" href={`/catalog?edit=${i.id}#item-form`}>
                          Edit
                        </Link>{" "}
                        <form action={deleteItem} style={{ display: "inline" }}>
                          <input type="hidden" name="id" value={i.id} />
                          <button className="btn small danger">Delete</button>
                        </form>
                      </td>
                    </tr>
                  )),
                ];
              })}
            </tbody>
          </table>
        )}
      </div>

      {!editing ? (
        <ItemForm codes={costCodes} types={costTypes} defaultMarkup={Number(settings?.default_markup_pct ?? 20)} />
      ) : null}

      <div className="grid-2">
        <section className="card stack">
          <h2>Cost codes</h2>
          {costCodes.map((c) => (
            <div key={c.id} className="row">
              <form action={saveCostCode} className="row" style={{ flex: 1 }}>
                <input type="hidden" name="id" value={c.id} />
                <input type="hidden" name="sort" value={c.sort} />
                <input name="code" defaultValue={c.code} style={{ width: "4.5rem" }} aria-label="Code" />
                <input name="name" defaultValue={c.name} style={{ flex: 1 }} aria-label="Name" />
                <button className="btn small">Save</button>
              </form>
              <form action={deleteCostCode}>
                <input type="hidden" name="id" value={c.id} />
                <button className="btn small danger">Delete</button>
              </form>
            </div>
          ))}
          <form action={saveCostCode} className="row">
            <input name="code" placeholder="Code" style={{ width: "4.5rem" }} required />
            <input name="name" placeholder="Name" style={{ flex: 1 }} required />
            <input name="sort" type="hidden" value={costCodes.length + 1} />
            <button className="btn small">Add</button>
          </form>
        </section>

        <section className="card stack">
          <h2>Cost types</h2>
          {costTypes.map((t) => (
            <div key={t.id} className="row">
              <form action={saveCostType} className="row" style={{ flex: 1 }}>
                <input type="hidden" name="id" value={t.id} />
                <input type="hidden" name="sort" value={t.sort} />
                <input name="name" defaultValue={t.name} style={{ flex: 1 }} aria-label="Name" />
                <button className="btn small">Save</button>
              </form>
              <form action={deleteCostType}>
                <input type="hidden" name="id" value={t.id} />
                <button className="btn small danger">Delete</button>
              </form>
            </div>
          ))}
          <form action={saveCostType} className="row">
            <input name="name" placeholder="New type" style={{ flex: 1 }} required />
            <input name="sort" type="hidden" value={costTypes.length + 1} />
            <button className="btn small">Add</button>
          </form>
        </section>
      </div>
    </>
  );
}
