"use client";

import { useState } from "react";

/**
 * A table row with a ▸ toggle in its first cell. Clicking it opens a second
 * row underneath that spans the table and shows what the line is made of.
 */
export function ExpandRow({
  label,
  cells,
  detail,
  colSpan,
  className,
  disabled,
}: {
  label: React.ReactNode;
  cells: React.ReactNode;
  detail: React.ReactNode;
  colSpan: number;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className={className}>
        <td>
          {disabled ? (
            <span className="expand-spacer" />
          ) : (
            <button
              type="button"
              className="expand"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              title={open ? "Hide what this is made of" : "Show what this is made of"}
            >
              {open ? "▾" : "▸"}
            </button>
          )}
          <span
            onClick={disabled ? undefined : (e) => !(e.target as HTMLElement).closest("a") && setOpen(!open)}
            style={disabled ? undefined : { cursor: "pointer" }}
          >
            {label}
          </span>
        </td>
        {cells}
      </tr>
      {open ? (
        <tr className="expand-detail">
          <td colSpan={colSpan}>{detail}</td>
        </tr>
      ) : null}
    </>
  );
}
