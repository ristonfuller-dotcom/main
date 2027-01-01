"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { compareOnOpen } from "@/app/(staff)/settings/qbo-actions";

/** Quiet while it works and when it's done. Speaks up only if it couldn't compare, so silence means it matched. */
export function CompareOnOpen() {
  const router = useRouter();
  const started = useRef(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    compareOnOpen()
      .then((r) => (r.error ? setError(r.error) : router.refresh()))
      .catch(() => setError("Reload to try again."));
  }, [router]);
  return error ? <p className="notice small" role="status">Couldn&apos;t check that bills match QuickBooks. {error}</p> : null;
}
