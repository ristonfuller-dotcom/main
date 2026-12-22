"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

type Item = { href: string; label: string; count?: number; short?: string; /** Another address whose pages light up this link. */ also?: string };

/** Left menu on a PC, bottom tabs on a phone. Same links as before, only placed differently. */
export function SideNav({ brand, main, more, who, home = "/today", moreLabel = "More" }: { brand: string; main: Item[]; more: Item[]; who: string; home?: string; moreLabel?: string }) {
  const path = usePathname();
  // A home link like /sub only lights up on itself, not on every page under it.
  const hit = (href: string) => path === href || (href !== "/sub" && path.startsWith(`${href}/`));
  // The longest matching link wins, so /subs/paperwork lights up its own link and not Subs.
  const active = [...main, ...more].filter((m) => hit(m.href) || (m.also && hit(m.also))).sort((a, b) => b.href.length - a.href.length)[0]?.href;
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
  // Counts on links hidden under More still show, on the More tab.
  const moreCount = tabMore.reduce((n, m) => n + (m.count ?? 0), 0);
  return (
    <>
      <aside className="sidenav no-print">
        <Link href={home} className="brand">
          {brand}
        </Link>
        <nav className="side-main">{main.map(link)}</nav>
        {more.length > 0 && (
          <>
            <div className="side-label">{moreLabel}</div>
            <nav className="side-more">{more.map(link)}</nav>
          </>
        )}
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
            {moreCount ? <span className="nav-count">{moreCount}</span> : null}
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
