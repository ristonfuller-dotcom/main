"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

type Item = { href: string; label: string; count?: number; short?: string };

/** Left menu on a PC, bottom tabs on a phone. Same links as before, only placed differently. */
export function SideNav({ brand, main, more, who }: { brand: string; main: Item[]; more: Item[]; who: string }) {
  const path = usePathname();
  const hit = (href: string) => path === href || path.startsWith(`${href}/`);
  // The longest matching link wins, so /subs/paperwork lights up its own link and not Subs.
  const active = [...main, ...more].filter((m) => hit(m.href)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const on = (href: string) => href === active;
  const link = (m: Item) => (
    <Link key={m.href} href={m.href} className={on(m.href) ? "on" : undefined} aria-current={on(m.href) ? "page" : undefined}>
      {m.short ? (
        <span>
          <span className="long-label">{m.label}</span>
          <span className="short-label">{m.short}</span>
        </span>
      ) : (
        <span>{m.label}</span>
      )}
      {m.count ? <span className="nav-count">{m.count}</span> : null}
    </Link>
  );
  // Phone tabs: the first four main items plus "More", which opens the rest.
  const tabs = main.slice(0, 4);
  const tabMore = [...main.slice(4), ...more];
  return (
    <>
      <aside className="sidenav no-print">
        <Link href="/today" className="brand">
          {brand}
        </Link>
        <nav className="side-main">{main.map(link)}</nav>
        <div className="side-label">More</div>
        <nav className="side-more">{more.map(link)}</nav>
        <form action="/auth/signout" method="post" className="side-who">
          <span>{who}</span>
          <button type="submit">Sign out</button>
        </form>
      </aside>
      <nav className="tabbar no-print">
        {tabs.map(link)}
        <details key={path} className={`tab-more${tabMore.some((m) => on(m.href)) ? " on" : ""}`}>
          <summary>
            <span>More</span>
          </summary>
          <div className="tab-menu">
            {tabMore.map(link)}
            <form action="/auth/signout" method="post">
              <button type="submit">Sign out ({who})</button>
            </form>
          </div>
        </details>
      </nav>
    </>
  );
}
