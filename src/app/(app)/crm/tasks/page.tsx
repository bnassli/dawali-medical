import Link from "next/link";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { requireActor } from "@/modules/auth/current-actor";
import type { CrmDictKey } from "@/modules/crm/i18n";
import { listOpenTasks, TASK_FILTERS, type TaskFilter } from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { crmLang, dateTimeOf } from "../_ui/lang";
import { TaskDoneButton } from "../_ui/quick-actions";
import { WithCard, withOpen } from "../_ui/with-card";

/** C1 (ADR-046): open follow-ups — mine, without an owner, referred to a team, or all. */
export default async function CrmTasksPage({ searchParams }: { searchParams: Promise<{ filter?: string; open?: string }> }) {
  const actor = await requireActor();
  const { lang, d } = await crmLang();
  const sp = await searchParams;
  const filter: TaskFilter = (TASK_FILTERS as readonly string[]).includes(sp.filter ?? "") ? (sp.filter as TaskFilter) : "all";
  const timeZone = getEnv().APP_TIME_ZONE;
  const tasks = await listOpenTasks(getDb(), actor, filter);
  const canWrite = actor.permissions.has(PERMISSIONS.CRM_WRITE);
  const body = (
    <section className="crm-card">
      <h2>{d.tasksTitle}</h2>
      <nav className="crm-tabs" aria-label={d.tasksTitle} style={{ margin: "8px 0 14px" }}>
        {TASK_FILTERS.map((f) => (
          <Link key={f} href={`/crm/tasks?filter=${f}`} className={f === filter ? "active" : undefined} aria-current={f === filter ? "page" : undefined}>
            {d[`filter_${f}` as CrmDictKey]}
          </Link>
        ))}
      </nav>
      {tasks.length === 0 ? <p className="crm-muted">{d.noTasks}</p> : null}
      <div className="crm-list">
        {tasks.map((t) => (
          <div key={t.id} className="crm-item">
            <div className="crm-grow">
              <div style={{ fontWeight: 600 }}>
                <Link href={withOpen("/crm/tasks", { filter }, t.contactId)}>
                  <bdi>{t.fullName}</bdi>
                </Link>
                {t.overdue ? <span className="crm-badge t-pink">{d.overdue}</span> : null}
                {t.team ? <span className="crm-badge t-peach">{d[`team_${t.team}` as CrmDictKey]}</span> : null}
              </div>
              <div className="crm-muted">
                {t.reason} · {dateTimeOf(t.dueAt, timeZone, lang)} · {t.team ? "" : t.owner ?? d.noOwner}
              </div>
            </div>
            <Link className="crm-btn small" href={withOpen("/crm/tasks", { filter }, t.contactId)}>
              {d.open}
            </Link>
            {canWrite ? <TaskDoneButton id={t.id} version={t.version} label={d.markDone} /> : null}
          </div>
        ))}
      </div>
    </section>
  );
  return (
    <WithCard actor={actor} openId={sp.open} closeHref={withOpen("/crm/tasks", { filter }, null)} lang={lang} d={d}>
      {body}
    </WithCard>
  );
}
