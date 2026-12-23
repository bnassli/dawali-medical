import { notFound } from "next/navigation";
import { requireActor } from "@/modules/auth/current-actor";
import { crmLang } from "../../_ui/lang";
import { ContactCardView } from "./card-view";

/** C1 (ADR-046): one person's card on its own page. */
export default async function CrmContactPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireActor();
  const { id } = await params;
  const { lang, d } = await crmLang();
  const card = await ContactCardView({ actor, id, lang, d });
  if (!card) notFound();
  return card;
}
