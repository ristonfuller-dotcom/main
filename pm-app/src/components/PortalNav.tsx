"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

type Item = { href: string; label: string; short?: string; count?: number };

/** The owner portal's menu: left side on a computer, bottom tabs on a phone (same look as the staff menu). */
export function PortalNav({ brand, items, who }: { brand: string; items: Item[]; who: string }) {
  const path = usePathname();
  const on = (href: string) => (href === "/portal" ? path === "/portal" : path === href || path.startsWith(`${href}/`));
  const link = (m: Item, tab = false) => (
    <Link key={m.href} href={m.href} className={on(m.href) ? "on" : undefined} aria-current={on(m.href) ? "page" : undefined}>
      <span>{tab && m.short ? m.short : m.label}</span>
      {m.count ? <span className="nav-count">{m.count}</span> : null}
    </Link>
  );
  const tabs = items.slice(0, 4);
  const rest = items.slice(4);
  return (
    <>
      <aside className="sidenav no-print">
        <Link href="/portal" className="brand">
          {brand}
        </Link>
        <div className="side-label">Owner portal</div>
        <nav className="side-main">{items.map((m) => link(m))}</nav>
        <form action="/auth/signout" method="post" className="side-who">
          <span>{who}</span>
          <button type="submit">Sign out</button>
        </form>
      </aside>
      <nav className="tabbar no-print">
        {tabs.map((m) => link(m, true))}
        {rest.length === 0 ? (
          <form action="/auth/signout" method="post" className="tab-out"><button type="submit">Sign out</button></form>
        ) : (
        <details key={path} className={`tab-more${rest.some((m) => on(m.href)) ? " on" : ""}`}>
          <summary>
            <span>More</span>
          </summary>
          <div className="tab-menu">
            {rest.map((m) => link(m))}
            <form action="/auth/signout" method="post">
              <button type="submit">Sign out ({who})</button>
            </form>
          </div>
        </details>
        )}
      </nav>
    </>
  );
}
