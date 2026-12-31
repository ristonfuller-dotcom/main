"use client";

/**
 * A task on the schedule chart that takes you to its row in the list below and
 * outlines it for a moment. A done task sits in the folded "Done" list, so that
 * opens first.
 */
export function TaskJump({ taskId, className, children }: { taskId: string; className?: string; children: React.ReactNode }) {
  const target = `task-${taskId}`;
  return (
    <a
      href={`#${target}`}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        const row = document.getElementById(target);
        if (!row) return;
        e.preventDefault();
        const fold = row.closest("details");
        if (fold) fold.open = true;
        const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        row.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center", inline: "nearest" });
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
        row.animate([{ outline: "4px solid var(--gold)", offset: 0.75 }, { outline: "4px solid transparent" }], 2500);
      }}
    >
      {children}
    </a>
  );
}
