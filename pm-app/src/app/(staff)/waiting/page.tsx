import { redirect } from "next/navigation";

/** Waiting on lives on the to-do list now. Old links and bookmarks land there. */
export default async function WaitingPage({ searchParams }: { searchParams: Promise<{ who?: string; job?: string; error?: string }> }) {
  const { who, job, error } = await searchParams;
  const u = new URLSearchParams({ show: who === "me" ? "mine" : "waiting" });
  if (job) u.set("job", job);
  if (error) u.set("error", error);
  redirect(`/list?${u}`);
}
