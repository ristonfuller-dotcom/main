"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { freshenQuickBooksCosts } from "@/app/(staff)/settings/qbo-actions";

export function FreshenOnOpen() {
  const router = useRouter();
  const started = useRef(false);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    freshenQuickBooksCosts()
      .then((changed) => changed && router.refresh())
      .catch(() => {})
      .finally(() => setBusy(false));
  }, [router]);
  return busy ? <p className="small muted" role="status">Checking QuickBooks for new costs…</p> : null;
}
