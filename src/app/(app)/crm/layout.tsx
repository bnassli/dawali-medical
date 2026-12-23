import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { requireActor } from "@/modules/auth/current-actor";
import { todayOverview } from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { avatar, crmLang } from "./_ui/lang";
import { CrmLanguageSwitch, CrmSideNav } from "./_ui/nav";
import { CrmToast } from "./_ui/toast";
import "./crm.css";

/** C1 (ADR-046): the CRM section — its own side menu, Arabic (RTL) or English. */
export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireActor();
  if (!actor.permissions.has(PERMISSIONS.CRM_READ)) notFound();
  const { lang, d } = await crmLang();
  const today = await todayOverview(getDb(), actor, { timeZone: getEnv().APP_TIME_ZONE });
  const k = today.kpis;
  const items = [
    { href: "/crm", label: d.navToday, icon: "today" as const, exact: true, count: today.queue.length },
    { href: "/crm/contacts", label: d.navContacts, icon: "contacts" as const },
    { href: "/crm/calls", label: d.navCalls, icon: "calls" as const },
    { href: "/crm/appointments", label: d.navAppointments, icon: "appointments" as const, count: k.toConfirm },
    { href: "/crm/tasks", label: d.navTasks, icon: "tasks" as const, count: k.followUps },
    ...(actor.permissions.has(PERMISSIONS.CRM_MANAGE) ? [{ href: "/crm/dashboard", label: d.navDashboard, icon: "dashboard" as const }] : []),
    ...(actor.permissions.has(PERMISSIONS.CRM_WRITE) ? [{ href: "/crm/agent-report", label: d.navReports, icon: "reports" as const }] : []),
    ...(actor.permissions.has(PERMISSIONS.CRM_MANAGE) ? [{ href: "/crm/options", label: d.navOptions, icon: "options" as const }] : []),
  ];
  const me = avatar(actor.displayName);
  return (
    <div className="crm-shell" dir={lang === "ar" ? "rtl" : "ltr"} lang={lang}>
      <CrmSideNav items={items} label={d.crm} callLabel={d.incomingCall} />
      <div className="crm-main">
        <div className="crm-head">
          <h1>{d.crm}</h1>
          <div className="crm-row">
            <CrmLanguageSwitch next={lang === "ar" ? "en" : "ar"} label={d.switchLang} />
            <span className="crm-user">
              <span className={`crm-av ${me.cls}`} style={{ width: 32, height: 32, fontSize: 14 }} aria-hidden="true">
                {me.initial}
              </span>
              {actor.displayName}
            </span>
          </div>
        </div>
        {children}
      </div>
      <CrmToast />
    </div>
  );
}
