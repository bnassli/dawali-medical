"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTransition } from "react";
import { setCrmLanguageAction } from "../actions";

export type CrmIcon = "call" | "calls" | "dashboard" | "reports" | "today" | "contacts" | "appointments" | "tasks" | "options";

/** Simple line icons for the side menu (drawn here, no icon library). */
function Icon({ name }: { name: CrmIcon }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {name === "call" ? (
        <>
          <path {...p} d="M5 4h3l2 5-2 1.5a11 11 0 0 0 5.5 5.5L15 14l5 2v3a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z" />
          <path {...p} d="M17 3v6M14 6h6" />
        </>
      ) : name === "calls" ? (
        <>
          <path {...p} d="M5 4h3l2 5-2 1.5a11 11 0 0 0 5.5 5.5L15 14l5 2v3a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z" />
          <path {...p} d="M15 4h6M15 8h6" />
        </>
      ) : name === "dashboard" ? (
        <path {...p} d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z" />
      ) : name === "reports" ? (
        <path {...p} d="M4 20h16M7 16v-5M12 16V6M17 16v-8" />
      ) : name === "today" ? (
        <path {...p} d="M4 11l8-7 8 7v9h-5v-6h-6v6H4z" />
      ) : name === "contacts" ? (
        <>
          <circle {...p} cx="11" cy="11" r="6" />
          <path {...p} d="M20 20l-4.5-4.5" />
        </>
      ) : name === "appointments" ? (
        <>
          <rect {...p} x="4" y="5" width="16" height="15" rx="2" />
          <path {...p} d="M4 10h16M9 3v4M15 3v4" />
        </>
      ) : name === "tasks" ? (
        <path {...p} d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" />
      ) : (
        <>
          <circle {...p} cx="12" cy="12" r="3" />
          <path {...p} d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
        </>
      )}
    </svg>
  );
}

export function CrmSideNav({
  items,
  label,
  callLabel,
}: {
  items: { href: string; label: string; icon: CrmIcon; count?: number; exact?: boolean }[];
  label: string;
  callLabel: string;
}) {
  const path = usePathname();
  return (
    <nav className="crm-side" aria-label={label}>
      <Link href="/crm/contacts?new=1&in=1" className="crm-call">
        <Icon name="call" />
        <span>{callLabel}</span>
      </Link>
      {items.map((i) => {
        const active = i.exact ? path === i.href : path === i.href || path.startsWith(`${i.href}/`);
        return (
          <Link key={i.href} href={i.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
            <Icon name={i.icon} />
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
