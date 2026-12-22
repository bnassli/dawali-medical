"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTransition } from "react";
import { setCrmLanguageAction } from "../actions";

export function CrmSideNav({ items, label, callLabel }: { items: { href: string; label: string; count?: number; exact?: boolean }[]; label: string; callLabel: string }) {
  const path = usePathname();
  return (
    <nav className="crm-side" aria-label={label}>
      <Link href="/crm/contacts?new=1" className="crm-call">
        {callLabel}
      </Link>
      {items.map((i) => {
        const active = i.exact ? path === i.href : path === i.href || path.startsWith(`${i.href}/`);
        return (
          <Link key={i.href} href={i.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
            <span>{i.label}</span>
            {i.count ? <span className="crm-count">{i.count}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}

export function CrmLanguageSwitch({ next, label }: { next: "ar" | "en"; label: string }) {
  const [pending, start] = useTransition();
  return (
    <button type="button" className="plain small" lang={next} disabled={pending} onClick={() => start(() => setCrmLanguageAction(next))}>
      {label}
    </button>
  );
}
