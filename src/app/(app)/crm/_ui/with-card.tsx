import type { CrmDict, CrmLang } from "@/modules/crm/i18n";
import type { ActorContext } from "@/modules/permissions/types";
import { ContactCardView } from "../contacts/[id]/card-view";

/** A link to the same list with a person's card open beside it (`?open=<id>`), keeping the list's own query. */
export function withOpen(path: string, params: Record<string, string | undefined>, id: string | null): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v && k !== "open") q.set(k, v);
  if (id) q.set("open", id);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

/**
 * C1 (ADR-046): a list with the chosen person's card beside it, as in the prototype —
 * the call, the booking and the follow-up from the same screen. Narrow screens stack them.
 */
export async function WithCard({
  actor,
  openId,
  closeHref,
  lang,
  d,
  children,
  incoming = false,
}: {
  actor: ActorContext;
  openId: string | undefined;
  closeHref: string;
  lang: CrmLang;
  d: CrmDict;
  children: React.ReactNode;
  /** The card's call form starts on "inbound". */
  incoming?: boolean;
}) {
  if (!openId) return <>{children}</>;
  const card = await ContactCardView({ actor, id: openId, lang, d, closeHref, incoming });
  return (
    <div className="crm-split">
      <div className="crm-split-list">{children}</div>
      <div className="crm-split-card">{card ?? <p className="crm-card crm-muted">{d.noOneFound}</p>}</div>
    </div>
  );
}
