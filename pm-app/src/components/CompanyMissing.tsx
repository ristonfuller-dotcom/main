import Link from "next/link";
import { createClient } from "@/lib/supabase/server";

/** Staff, before something goes to a sub: they need to see who it's from and how to reach you. */
export async function CompanyMissing() {
  const supabase = await createClient();
  const { data: c } = await supabase.from("company_settings").select("name, phone, email").maybeSingle();
  const name = (c?.name as string | null)?.trim();
  const noName = !name || name === "Your Company";
  const missing = [noName && "company name", !c?.phone && "phone", !c?.email && "email"].filter(Boolean) as string[];
  if (!missing.length) return null;
  return (
    <div className="banner-warn no-print" role="status">
      <div className="banner-title">Before you send: your {missing.join(" and ").replace(/ and (?=.* and )/, ", ")} {missing.length === 1 ? "isn't" : "aren't"} filled in</div>
      <div className="small">
        {noName ? "Contracts and emails don't say who they're from. " : ""}
        {!c?.phone || !c?.email ? "Subs have no way to ask you a question, and replies to emails go nowhere without a company email." : ""}
      </div>
      <Link className="btn" href="/settings">Fill in company settings</Link>
    </div>
  );
}
