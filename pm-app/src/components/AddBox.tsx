"use client";

import { useState } from "react";

/** One line to type a to-do in. Enter adds it; a pasted list (or Shift+Enter) grows the box, one item per line. */
export function AddBox() {
  const [text, setText] = useState("");
  return (
    <textarea
      name="items"
      rows={Math.min(8, text.split("\n").length)}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
        e.preventDefault();
        if (text.trim()) e.currentTarget.form?.requestSubmit();
      }}
      placeholder="Add something to do"
      aria-label="New items"
    />
  );
}
