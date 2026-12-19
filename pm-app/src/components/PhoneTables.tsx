"use client";

import { useEffect } from "react";

/**
 * On a phone, a table that is too wide for the screen turns into a stack of
 * cards: one card per row, each value with its column name beside it. No
 * sideways scrolling, nothing cut off. On a PC nothing changes.
 *
 * It only adds data-* attributes (React leaves those alone), and the look
 * itself lives in phone.css. A table can opt out with data-cards="off".
 */
const PHONE = "(max-width: 640px)";

/** A column's name as read aloud: a line break ("Start<br>End") reads as "Start / End". */
function headText(th: HTMLTableCellElement) {
  let out = "";
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) out += n.textContent;
    else if (n.nodeName === "BR") out += " / ";
    else n.childNodes.forEach(walk);
  };
  walk(th);
  return out.replace(/\s+/g, " ").trim();
}

function labelTable(table: HTMLTableElement) {
  const head = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!head) return;
  const names: string[] = [];
  for (const th of Array.from(head.cells)) {
    const text = headText(th);
    for (let i = 0; i < Math.max(1, th.colSpan); i++) names.push(text);
  }
  // A first column of tick boxes (pick rows to move, pay...): the box sits beside the card's title.
  const body = Array.from(table.tBodies).flatMap((b) => Array.from(b.rows)).filter((r) => r.cells.length > 1);
  const ticks =
    body.length > 0 &&
    body.every((r) => {
      const c = r.cells[0];
      return !(c.textContent ?? "").trim() && !!c.querySelector('input[type="checkbox"]');
    });
  if (ticks !== (table.getAttribute("data-cards-lead") === "tick")) {
    if (ticks) table.setAttribute("data-cards-lead", "tick");
    else table.removeAttribute("data-cards-lead");
  }
  const rows = [...Array.from(table.tBodies).flatMap((b) => Array.from(b.rows)), ...Array.from(table.tFoot?.rows ?? [])];
  for (const tr of rows) {
    let col = 0;
    for (const cell of Array.from(tr.cells)) {
      const label = cell.colSpan > 1 ? "" : (names[col] ?? "");
      if (cell.getAttribute("data-label") !== label) cell.setAttribute("data-label", label);
      col += Math.max(1, cell.colSpan);
    }
  }
}

function tooWide(table: HTMLTableElement) {
  const box = table.parentElement;
  if (!box) return false;
  // Four or more columns never read well on a phone, even when they squeeze in.
  const cols = Array.from(table.tHead?.rows[0]?.cells ?? []).reduce((n, c) => n + Math.max(1, c.colSpan), 0);
  if (cols >= 4) return true;
  return table.scrollWidth > box.clientWidth + 2 || table.getBoundingClientRect().right > window.innerWidth + 1;
}

let shownTab: Element | null = null;

function run() {
  if (!window.matchMedia("(max-width: 760px)").matches) return;
  // The job's tabs are one swipeable row on a phone: keep the open one in view.
  const tab = document.querySelector(".job-tabs [aria-current=page]");
  if (tab && tab !== shownTab) {
    shownTab = tab;
    const strip = tab.parentElement!;
    strip.scrollLeft += tab.getBoundingClientRect().left - strip.getBoundingClientRect().left - 16;
  }
  if (!window.matchMedia(PHONE).matches) return;
  for (const table of Array.from(document.querySelectorAll<HTMLTableElement>("table"))) {
    const state = table.getAttribute("data-cards");
    if (state === "off") continue;
    if (state !== "on") {
      if (!table.tHead || !tooWide(table)) continue;
      table.setAttribute("data-cards", "on");
    }
    labelTable(table);
  }
}

export function PhoneTables() {
  useEffect(() => {
    let queued = 0;
    const schedule = () => {
      if (queued) return;
      queued = requestAnimationFrame(() => {
        queued = 0;
        run();
      });
    };
    run();
    const watch = new MutationObserver(schedule);
    watch.observe(document.body, { childList: true, subtree: true });
    const media = window.matchMedia(PHONE);
    media.addEventListener("change", schedule);
    // Fonts arriving can widen a table after the first check.
    document.fonts?.ready
      .then(() => {
        shownTab = null;
        schedule();
      })
      .catch(() => {});
    return () => {
      watch.disconnect();
      media.removeEventListener("change", schedule);
      if (queued) cancelAnimationFrame(queued);
    };
  }, []);
  return null;
}
