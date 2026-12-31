"use client";

import { useEffect, useRef, useState } from "react";
import type { CertificateAnswer } from "@/app/paperwork/read/route";
import { date } from "@/lib/format";

type Note = { good: boolean; lines: string[] };

const TYPE_IT = "We couldn't read the dates off this file. Please type them in.";

/**
 * Picks a certificate and fills in the form's end dates from it. Only fills in what it is
 * sure of, always says what it did, and every date stays a normal box anyone can change.
 */
export function CertificateFile({ name, label, kind, className = "" }: { name: string; label: string; kind: "insurance" | "workers_comp"; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const turn = useRef(0);
  const [note, setNote] = useState<Note | null>(null);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    const el = input.current;
    const form = el?.form;
    if (!el || !form) return;
    // The form empties after a save, and the note goes with it.
    const clear = () => {
      turn.current++;
      el.setCustomValidity("");
      setReading(false);
      setNote(null);
    };
    form.addEventListener("reset", clear);
    return () => form.removeEventListener("reset", clear);
  }, []);

  function fill(form: HTMLFormElement, { dates, today }: CertificateAnswer, before: Map<string, string>): Note {
    if (!dates) return { good: false, lines: [TYPE_IT] };
    const lines: string[] = [];
    let good = true;
    let old = false;
    const box = (n: string) => form.elements.namedItem(n) as HTMLInputElement | null;
    const put = (n: string, what: string, value: string) => {
      const el = box(n);
      if (!el) return;
      // They typed a date while we were reading: theirs stays.
      if (el.value === before.get(n)) el.value = value;
      lines.push(`${what} ${value < today ? "ended" : "good until"} ${date(value)}.`);
      if (value < today) old = true;
    };

    if (kind === "insurance") {
      if (dates.liability) put("insurance_expires", "Liability insurance", dates.liability);
      else {
        good = false;
        lines.push("We couldn't find the liability insurance end date. Please type it in.");
      }
    }

    // Sub portal: three answers to pick from. Staff page: one "No employees" box.
    const picks = Array.from(form.querySelectorAll<HTMLInputElement>("input[type=radio][name=workers_comp]"));
    const picked = picks.find((p) => p.checked)?.value;
    const exempt = box("workers_comp_exempt");
    if (dates.workersComp) {
      if (kind === "workers_comp" || picked !== "separate") {
        if (kind === "insurance") picks.forEach((p) => (p.checked = p.value === "same"));
        if (exempt) exempt.checked = false;
        put("workers_comp_expires", "Workers comp", dates.workersComp);
      }
    } else if (kind === "workers_comp" || !dates.workersCompBlank) {
      if (kind === "workers_comp" || (picked !== "none" && picked !== "separate" && !exempt?.checked)) {
        good = false;
        lines.push("We couldn't find the workers comp end date. Please type it in.");
      }
    } else if (picked === "none" || exempt?.checked) {
      lines.push("The workers comp part is blank, which is fine with no employees.");
    } else if (picked !== "separate") {
      lines.push(
        exempt
          ? 'The workers comp part is blank. If they have no employees, tick "No employees". If they do, ask for their separate certificate.'
          : 'The workers comp part is blank. That\'s fine if you have no employees: just pick "I have no employees" below.',
      );
    }
    if (old) lines.push(exempt ? "That's out of date. Ask them for the current certificate." : "That's out of date. Ask your insurance agent for the current certificate.");
    return { good: good && !old, lines };
  }

  async function read() {
    const el = input.current;
    const form = el?.form;
    if (!el || !form) return;
    const mine = ++turn.current;
    const file = el.files?.[0];
    el.setCustomValidity("");
    setReading(false);
    setNote(null);
    if (!file) return;
    if (file.type !== "application/pdf") {
      setNote({ good: false, lines: ["Dates can't be read off a photo. Please type them in."] });
      return;
    }
    const before = new Map(["insurance_expires", "workers_comp_expires"].map((n) => [n, (form.elements.namedItem(n) as HTMLInputElement | null)?.value ?? ""]));
    // Saving now would keep last year's date, so the Save button waits for the answer (15 seconds at most).
    setReading(true);
    el.setCustomValidity("Still reading the certificate. Give it a second.");
    let next: Note;
    try {
      const body = new FormData();
      body.set("file", file);
      const r = await fetch("/paperwork/read", { method: "POST", body, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(String(r.status));
      const answer = (await r.json()) as CertificateAnswer;
      if (mine !== turn.current) return;
      next = fill(form, answer, before);
    } catch {
      if (mine !== turn.current) return;
      next = { good: false, lines: [TYPE_IT] };
    }
    el.setCustomValidity("");
    setReading(false);
    setNote(next);
  }

  return (
    <div className={`cert-file ${className}`}>
      <label>
        {label}
        <input ref={input} type="file" name={name} accept="application/pdf,image/jpeg,image/png" onChange={read} />
      </label>
      <div role="status" className="cert-note small">
        {reading && <span className="muted">Reading the dates…</span>}
        {note && (
          <div className={note.good ? "success" : "notice"}>
            {note.good && <strong>Read off the certificate. Check it&apos;s right, then save.</strong>}
            {note.lines.map((l) => <div key={l}>{l}</div>)}
          </div>
        )}
      </div>
    </div>
  );
}
