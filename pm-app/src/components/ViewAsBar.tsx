import { isLocalMode } from "@/lib/supabase/server";
import { TEST_LABEL } from "@/lib/local/view-as";
import { backToJobManager } from "@/app/choose/actions";

/** While the owner looks through a test login, a bar on every page says so and takes them back. */
export async function ViewAsBar() {
  if (!isLocalMode()) return null;
  const { viewingAs } = await import("@/lib/local/client");
  const view = await viewingAs();
  if (!view) return null;
  return (
    <form action={backToJobManager} className="view-as-bar">
      <span>
        Viewing as <strong>{TEST_LABEL[view.kind]}</strong>
      </span>
      <a href="/choose">Switch</a>
      <button type="submit">Back to Job Manager</button>
    </form>
  );
}
