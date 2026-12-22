"use client";

/**
 * A checkbox that ticks or clears every row checkbox shown for one form
 * (inputs with form={formId} and name="ids"). Rows not on the page (past the
 * first 100, or filtered out) are never ticked.
 */
export function SelectAll({ formId, label = "Select all shown" }: { formId: string; label?: string }) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      title={label}
      style={{ width: "auto" }}
      onChange={(e) => {
        const on = e.currentTarget.checked;
        document
          .querySelectorAll<HTMLInputElement>(`input[type="checkbox"][name="ids"][form="${formId}"]`)
          .forEach((box) => (box.checked = on));
      }}
    />
  );
}
