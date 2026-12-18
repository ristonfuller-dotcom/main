"use client";

/**
 * An "Edit" toggle (like <details>) that, when opened, scrolls the screen so
 * the edit form is in view and puts the cursor in its first box. Saves
 * scrolling down (and sideways on a phone) to find the form.
 */
export function EditDetails({ children, label = "Edit" }: { children: React.ReactNode; label?: string }) {
  return (
    <details
      onToggle={(e) => {
        const el = e.currentTarget;
        if (!el.open) return;
        // Wait a frame so the form has its real size before scrolling to it.
        requestAnimationFrame(() => {
          el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
          el.querySelector<HTMLElement>("input:not([type=hidden]), select")?.focus({ preventScroll: true });
        });
      }}
    >
      <summary className="small">{label}</summary>
      {children}
    </details>
  );
}
