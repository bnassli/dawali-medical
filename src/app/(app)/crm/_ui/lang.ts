import { cookies } from "next/headers";
import { CRM_DICTS, CRM_LANG_COOKIE, parseCrmLang, type CrmDict, type CrmLang } from "@/modules/crm/i18n";
import type { CrmOptionView } from "@/modules/crm/service";

/** The CRM screens' language for this request (cookie, Arabic by default). */
export async function crmLang(): Promise<{ lang: CrmLang; d: CrmDict }> {
  const lang = parseCrmLang((await cookies()).get(CRM_LANG_COOKIE)?.value);
  return { lang, d: CRM_DICTS[lang] };
}

/** An option's label in the screen language. */
export function optLabel(o: Pick<CrmOptionView, "label" | "labelEn">, lang: CrmLang): string {
  return lang === "en" && o.labelEn ? o.labelEn : o.label;
}

const PALETTE = ["t-lav", "t-pink", "t-green", "t-blue", "t-peach"];
/** A stable pastel avatar for a name. */
export function avatar(name: string): { initial: string; cls: string } {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { initial: [...name.trim()][0] ?? "؟", cls: PALETTE[h % PALETTE.length]! };
}

/** "13:30" in the clinic's time zone. */
export function clockOf(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
}

/** "Mon 1 Mar 13:30" / "الاثنين 1 مارس 13:30" in the clinic's time zone. */
export function dateTimeOf(date: Date, timeZone: string, lang: CrmLang): string {
  return new Intl.DateTimeFormat(lang === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}
