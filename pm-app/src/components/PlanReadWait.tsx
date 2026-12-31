"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/** Shown while the plans are being read: looks again every few seconds and turns into the drafts by itself. */
export function PlanReadWait({ since }: { since: string }) {
  const router = useRouter();
  const [mins, setMins] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => {
      setMins(Math.floor((Date.now() - new Date(since).getTime()) / 60_000));
      if (!document.hidden) router.refresh();
    }, 5000);
    return () => window.clearInterval(t);
  }, [router, since]);
  return (
    <p className="notice" role="status">
      <strong>Reading the plans{mins > 0 ? ` (${mins} min so far)` : ""}…</strong> This takes several minutes. You can leave this page and come back.
    </p>
  );
}
