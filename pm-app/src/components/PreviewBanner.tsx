import { cookies } from "next/headers";
import { getPreview } from "@/lib/preview";

/** Shown on every portal page while the owner is looking as a sub or client. */
export async function PreviewBanner() {
  const p = await getPreview();
  if (!p) return null;
  const blocked = (await cookies()).has("pm_view_as_blocked");
  const what = p.kind === "sub" ? "sub portal" : "owner portal";
  return (
    <div
      role="status"
      style={{
        position: "sticky",
        top: 0,
        zIndex: 1000,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px 16px",
        padding: "10px 16px",
        background: "#b91c1c",
        color: "#fff",
        fontWeight: 600,
        fontSize: 15,
      }}
    >
      <span>
        You are looking at the {what} as <strong>{p.name}</strong>. Look only: buttons here won&apos;t save, sign or send anything.
        {blocked && <span style={{ display: "block", fontWeight: 400 }}>That button was stopped. Nothing was saved or sent.</span>}
      </span>
      {/* A plain link (not a form), so it works even though forms are blocked while looking. */}
      <a
        href={`/view-as/exit?kind=${p.kind}&id=${p.id}`}
        style={{ background: "#fff", color: "#b91c1c", padding: "6px 14px", borderRadius: 4, textDecoration: "none", fontWeight: 700 }}
      >
        Exit and go back
      </a>
    </div>
  );
}
