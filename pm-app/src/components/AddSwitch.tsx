"use client";

import { useState, type ReactNode } from "react";

/** The add box on the to-do list: our own to-do, or something someone outside is waiting on. */
export function AddSwitch({ todo, waiting, start }: { todo: ReactNode; waiting: ReactNode; start: "todo" | "waiting" }) {
  const [on, setOn] = useState(start);
  return (
    <div className="add-switch">
      <div className="todo-switch" role="group" aria-label="What to add">
        <button type="button" aria-pressed={on === "todo"} onClick={() => setOn("todo")}>Add a to-do</button>
        <button type="button" aria-pressed={on === "waiting"} onClick={() => setOn("waiting")}>Add a Waiting on</button>
      </div>
      <div hidden={on !== "todo"}>{todo}</div>
      <div hidden={on !== "waiting"}>{waiting}</div>
    </div>
  );
}
