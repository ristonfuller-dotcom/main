"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { estimateTotals, lineCost, linePrice, toNumber } from "@/lib/estimate-math";
import { money } from "@/lib/format";
import type { CatalogItem, CostCode, CostType } from "@/lib/types";
import { saveEstimate, type LineInput } from "../actions";

type Props = {
  estimateId: string;
  initial: { title: string; scope: string; terms: string; lines: LineInput[] };
  catalog: CatalogItem[];
  codes: CostCode[];
  types: CostType[];
  taxRate: number;
  defaultMarkup: number;
  editable: boolean;
};

function newId() {
  return crypto.randomUUID();
}

function blankLine(defaultMarkup: number, group: string | null): LineInput {
  return {
    id: newId(),
    group_name: group,
    catalog_item_id: null,
    cost_code_id: null,
    cost_type_id: null,
    name: "",
    description: null,
    quantity: 1,
    unit: "ea",
    unit_cost: 0,
    markup_pct: defaultMarkup,
    taxable: false,
    is_optional: false,
    is_selected: true,
    is_allowance: false,
  };
}

export function EstimateEditor({ estimateId, initial, catalog, codes, types, taxRate, defaultMarkup, editable }: Props) {
  const [title, setTitle] = useState(initial.title);
  const [scope, setScope] = useState(initial.scope);
  const [terms, setTerms] = useState(initial.terms);
  const [lines, setLines] = useState<LineInput[]>(initial.lines);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState("");
  const [currentGroup, setCurrentGroup] = useState("");

  const editorRef = useRef<HTMLDivElement>(null);

  // Unsaved lines must not be lost or skipped: warn before leaving, and stop the
  // page's other buttons (Send to client, Approve as budget...) until they're saved.
  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLElement | null;
      if (form && editorRef.current?.contains(form)) return;
      e.preventDefault();
      e.stopPropagation();
      setMessage({ kind: "error", text: "Save your changes first: press Save estimate, then try again." });
      editorRef.current?.querySelector<HTMLElement>("[data-save-estimate]")?.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    window.addEventListener("beforeunload", onLeave);
    window.addEventListener("submit", onSubmit, true);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      window.removeEventListener("submit", onSubmit, true);
    };
  }, [dirty]);

  const codeById = useMemo(() => new Map(codes.map((c) => [c.id, c])), [codes]);

  const numericLines = lines.map((l) => ({
    ...l,
    quantity: toNumber(l.quantity),
    unit_cost: toNumber(l.unit_cost),
    markup_pct: toNumber(l.markup_pct),
  }));
  const totals = estimateTotals(numericLines, taxRate);

  const results = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return catalog
      .filter((i) => {
        const code = i.cost_code_id ? codeById.get(i.cost_code_id) : null;
        return `${i.name} ${i.description ?? ""} ${code?.code ?? ""} ${code?.name ?? ""}`.toLowerCase().includes(q);
      })
      .slice(0, 30);
  }, [search, catalog, codeById]);

  function change(updater: (prev: LineInput[]) => LineInput[]) {
    setLines(updater);
    setDirty(true);
    setMessage(null);
  }

  function update(id: string, patch: Partial<LineInput>) {
    change((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  }

  function addFromCatalog(item: CatalogItem) {
    change((prev) => [
      ...prev,
      {
        ...blankLine(defaultMarkup, currentGroup.trim() || null),
        catalog_item_id: item.id,
        cost_code_id: item.cost_code_id,
        cost_type_id: item.cost_type_id,
        name: item.name,
        description: item.description,
        unit: item.unit,
        unit_cost: Number(item.unit_cost),
        markup_pct: Number(item.markup_pct),
        taxable: item.taxable,
      },
    ]);
    setSearch("");
  }

  function move(index: number, dir: -1 | 1) {
    change((prev) => {
      const next = [...prev];
      const j = index + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[index], next[j]] = [next[j], next[index]];
      return next;
    });
  }

  function save() {
    startTransition(async () => {
      const res = await saveEstimate({
        estimateId,
        title,
        scope,
        terms,
        lines: numericLines,
      });
      if ("error" in res) setMessage({ kind: "error", text: res.error });
      else {
        setDirty(false);
        setMessage({ kind: "success", text: "Saved." });
      }
    });
  }

  const ro = !editable;

  return (
    <div ref={editorRef}>
      <section className="card stack">
        <div className="form-grid">
          <label className="wide">
            Title on the proposal
            <input
              value={title}
              disabled={ro}
              onChange={(e) => {
                setTitle(e.target.value);
                setDirty(true);
              }}
            />
          </label>
          <label className="wide">
            Scope of work
            <textarea
              value={scope}
              disabled={ro}
              placeholder="What is included, in plain words the client will read."
              onChange={(e) => {
                setScope(e.target.value);
                setDirty(true);
              }}
            />
          </label>
        </div>
      </section>

      <section className="card">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: "0.5rem" }}>
          <h2 style={{ margin: 0 }}>Line items</h2>
          <span className="small muted">Cost and markup stay private. The client sees the price.</span>
        </div>

        {!ro ? (
          <div className="row" style={{ marginBottom: "0.75rem", alignItems: "flex-end" }}>
            <label style={{ flex: "2 1 260px" }} className="picker">
              Add from price list
              <input
                value={search}
                placeholder="Search: drywall, plumbing, 09…"
                onChange={(e) => setSearch(e.target.value)}
              />
              {results.length > 0 ? (
                <div className="picker-results">
                  {results.map((i) => {
                    const code = i.cost_code_id ? codeById.get(i.cost_code_id) : null;
                    return (
                      <button type="button" key={i.id} onClick={() => addFromCatalog(i)}>
                        <span>
                          {i.name}
                          <span className="small muted"> {code ? `· ${code.code}` : ""}</span>
                        </span>
                        <span className="small muted nowrap">
                          {money(i.unit_cost)}/{i.unit}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </label>
            <label style={{ flex: "1 1 160px" }}>
              Group for new lines
              <input
                value={currentGroup}
                placeholder="e.g. Bathroom"
                onChange={(e) => setCurrentGroup(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn"
              onClick={() => change((prev) => [...prev, blankLine(defaultMarkup, currentGroup.trim() || null)])}
            >
              Add custom line
            </button>
          </div>
        ) : null}

        <div className="table-wrap">
          <table className="editor-table">
            <thead>
              <tr>
                <th style={{ minWidth: 220 }}>Item</th>
                <th style={{ minWidth: 140 }}>Code / type</th>
                <th className="num w-qty">Qty</th>
                <th className="w-unit">Unit</th>
                <th className="num w-money">Unit cost</th>
                <th className="num w-pct">Markup %</th>
                <th className="num">Cost</th>
                <th className="num">Price</th>
                <th className="w-flags">Options</th>
                {!ro ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr>
                  <td colSpan={10} className="muted">
                    No lines yet. Search the price list above or add a custom line.
                  </td>
                </tr>
              ) : null}
              {lines.map((l, index) => {
                const prevGroup = index > 0 ? lines[index - 1].group_name ?? "" : null;
                const group = l.group_name ?? "";
                const n = numericLines[index];
                return [
                  group !== prevGroup && (group || index > 0) ? (
                    <tr className="group-row" key={`g-${l.id}`}>
                      <td colSpan={10}>{group || "Ungrouped"}</td>
                    </tr>
                  ) : null,
                  <tr key={l.id} className={l.is_optional && !l.is_selected ? "dim" : ""}>
                    <td>
                      <input
                        value={l.name}
                        disabled={ro}
                        placeholder="Item name"
                        aria-label="Item name"
                        onChange={(e) => update(l.id, { name: e.target.value })}
                      />
                      <input
                        value={l.description ?? ""}
                        disabled={ro}
                        placeholder="Description (optional)"
                        aria-label="Description"
                        style={{ marginTop: 4, fontSize: "0.8rem" }}
                        onChange={(e) => update(l.id, { description: e.target.value })}
                      />
                      <input
                        value={l.group_name ?? ""}
                        disabled={ro}
                        placeholder="Group"
                        aria-label="Group"
                        style={{ marginTop: 4, fontSize: "0.8rem" }}
                        onChange={(e) => update(l.id, { group_name: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        value={l.cost_code_id ?? ""}
                        disabled={ro}
                        aria-label="Cost code"
                        onChange={(e) => update(l.id, { cost_code_id: e.target.value || null })}
                      >
                        <option value="">No code</option>
                        {codes.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.code} {c.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={l.cost_type_id ?? ""}
                        disabled={ro}
                        aria-label="Cost type"
                        style={{ marginTop: 4 }}
                        onChange={(e) => update(l.id, { cost_type_id: e.target.value || null })}
                      >
                        <option value="">No type</option>
                        {types.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        inputMode="decimal"
                        value={String(l.quantity)}
                        disabled={ro}
                        aria-label="Quantity"
                        className="right"
                        onChange={(e) => update(l.id, { quantity: e.target.value as unknown as number })}
                      />
                    </td>
                    <td>
                      <input
                        value={l.unit}
                        disabled={ro}
                        aria-label="Unit"
                        onChange={(e) => update(l.id, { unit: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        inputMode="decimal"
                        value={String(l.unit_cost)}
                        disabled={ro}
                        aria-label="Unit cost"
                        className="right"
                        onChange={(e) => update(l.id, { unit_cost: e.target.value as unknown as number })}
                      />
                    </td>
                    <td>
                      <input
                        inputMode="decimal"
                        value={String(l.markup_pct)}
                        disabled={ro}
                        aria-label="Markup percent"
                        className="right"
                        onChange={(e) => update(l.id, { markup_pct: e.target.value as unknown as number })}
                      />
                    </td>
                    <td className="num">{money(lineCost(n))}</td>
                    <td className="num">
                      <strong>{money(linePrice(n))}</strong>
                    </td>
                    <td>
                      <div className="flags">
                        <label>
                          <input
                            type="checkbox"
                            checked={l.taxable}
                            disabled={ro}
                            onChange={(e) => update(l.id, { taxable: e.target.checked })}
                          />
                          Taxable
                        </label>
                        <label title="The client can choose to add this">
                          <input
                            type="checkbox"
                            checked={l.is_optional}
                            disabled={ro}
                            onChange={(e) =>
                              update(l.id, { is_optional: e.target.checked, is_selected: !e.target.checked })
                            }
                          />
                          Optional
                        </label>
                        <label title="A placeholder amount for choices the client makes later">
                          <input
                            type="checkbox"
                            checked={l.is_allowance}
                            disabled={ro}
                            onChange={(e) => update(l.id, { is_allowance: e.target.checked })}
                          />
                          Allowance
                        </label>
                      </div>
                    </td>
                    {!ro ? (
                      <td className="nowrap">
                        <button type="button" className="btn small" aria-label="Move up" onClick={() => move(index, -1)}>
                          ↑
                        </button>
                        <button type="button" className="btn small" aria-label="Move down" onClick={() => move(index, 1)}>
                          ↓
                        </button>
                        <button
                          type="button"
                          className="btn small danger"
                          aria-label="Remove line"
                          onClick={() => change((prev) => prev.filter((x) => x.id !== l.id))}
                        >
                          ✕
                        </button>
                      </td>
                    ) : null}
                  </tr>,
                ];
              })}
            </tbody>
          </table>
        </div>

        <table className="totals" style={{ maxWidth: 340 }}>
          <tbody>
            <tr>
              <td className="muted">Your cost</td>
              <td className="num">{money(totals.cost)}</td>
            </tr>
            <tr>
              <td className="muted">
                Profit ({totals.marginPct}% margin)
              </td>
              <td className="num">{money(totals.profit)}</td>
            </tr>
            <tr>
              <td>Subtotal</td>
              <td className="num">{money(totals.subtotal)}</td>
            </tr>
            <tr>
              <td>Sales tax ({Number((taxRate * 100).toFixed(3))}%)</td>
              <td className="num">{money(totals.tax)}</td>
            </tr>
            <tr className="grand">
              <td>Total</td>
              <td className="num">{money(totals.total)}</td>
            </tr>
          </tbody>
        </table>
        {lines.some((l) => l.is_optional) ? (
          <p className="small muted right">Optional items count in the total only when selected. The client picks them when signing.</p>
        ) : null}
      </section>

      <section className="card">
        <label>
          Terms
          <textarea
            value={terms}
            disabled={ro}
            onChange={(e) => {
              setTerms(e.target.value);
              setDirty(true);
            }}
          />
        </label>
      </section>

      {!ro ? (
        <div className="sticky-actions">
          <button type="button" className="btn primary" onClick={save} disabled={pending || !dirty} data-save-estimate>
            {pending ? "Saving…" : dirty ? "Save estimate" : "Saved"}
          </button>
          {dirty ? <span className="small muted">You have unsaved changes.</span> : null}
          {message ? <span className={message.kind}>{message.text}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
