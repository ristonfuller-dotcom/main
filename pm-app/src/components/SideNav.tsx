"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Pop } from "./Pop";

type Item = { href: string; label: string; count?: number; short?: string; /** Another address whose pages light up this link. */ also?: string };

/** The links under More, sorted under a heading. */
export type NavGroup = { title: string; items: Item[] };

/**
 * The menu on a PC (down the left, or one row across the top, depending on the
 * look) and the bottom tabs on a phone. Everyday pages are always showing; the
 * rest are in groups under More.
 */
export function SideNav({ brand, main, groups = [], foot = [], who, home = "/today" }: { brand: string; main: Item[]; groups?: NavGroup[]; /** Next to Sign out. */ foot?: Item[]; who: string; home?: string }) {
  const path = usePathname();
  const grouped = groups.flatMap((g) => g.items);
  // A home link like /sub only lights up on itself, not on every page under it.
  const hit = (href: string) => path === href || (href !== "/sub" && path.startsWith(`${href}/`));
  // The longest matching link wins, so /subs/paperwork lights up its own link and not Subs.
  const active = [...main, ...grouped, ...foot].filter((m) => hit(m.href) || (m.also && hit(m.also))).sort((a, b) => b.href.length - a.href.length)[0]?.href;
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
  const sorted = groups.map((g) => (
    <div key={g.title} className="nav-group">
      <div className="side-label">{g.title}</div>
      {g.items.map(link)}
    </div>
  ));
  const sum = (items: Item[]) => items.reduce((n, m) => n + (m.count ?? 0), 0);
  const count = (n: number) => (n ? <span className="nav-count">{n}</span> : null);
  // Phone tabs: the first four main items plus "More", which opens the rest.
  const tabs = main.slice(0, 4);
  const tabMain = main.slice(4);
  const tabMore = [...tabMain, ...grouped, ...foot];
  return (
    <>
      <aside className="sidenav no-print">
        <Link href={home} className="brand">
          {brand}
        </Link>
        <nav className="side-main">
          {main.map(link)}
          {groups.length > 0 && (
            <Pop key={path} className="side-more" panel="side-panel" on={grouped.some((m) => on(m.href))} label={<><span>More</span>{count(sum(grouped))}</>}>
              {sorted}
            </Pop>
          )}
        </nav>
        <form action="/auth/signout" method="post" className="side-who">
          <span className="who-name">{who}</span>
          <span className="side-foot">
            {foot.map(link)}
            <button type="submit" title={who}>Sign out</button>
          </span>
        </form>
      </aside>
      <nav className="tabbar no-print">
        {tabs.map(link)}
        <Pop
          key={path}
          className="tab-more"
          panel={`tab-menu${groups.length ? " grouped" : ""}`}
          on={tabMore.some((m) => on(m.href))}
          label={
            <>
              <span>More</span>
              {/* Counts on links hidden under More still show, on the More tab. */}
              {count(sum(tabMore))}
            </>
          }
        >
          {tabMain.length > 0 && <div className="nav-row">{tabMain.map(link)}</div>}
          {sorted}
          <form action="/auth/signout" method="post" className="nav-row">
            {foot.map(link)}
            <button type="submit" title={who}>Sign out{groups.length ? "" : ` (${who})`}</button>
          </form>
        </Pop>
      </nav>
    </>
  );
}
