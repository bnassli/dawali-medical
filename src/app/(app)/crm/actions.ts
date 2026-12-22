"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { ZodError } from "zod";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { requireActor } from "@/modules/auth/current-actor";
import { CRM_DICTS, CRM_LANG_COOKIE, fillCrm, parseCrmLang, type CrmDict, type CrmDictKey } from "@/modules/crm/i18n";
import {
  addCrmOption,
  completeTask,
  createContact,
  createContactFromPatient,
  createTask,
  CrmError,
  dismissMissedCall,
  linkContactPatient,
  logCall,
  openInquiry,
  recordMissedCall,
  requestBranchTransfer,
  rescheduleAppointment,
  resolveBranchTransfer,
  setAppointmentStatus,
  setContactOwner,
  setCrmOptionActive,
  setNoMarketing,
  setReconciliation,
  updateContact,
  type AddCrmOptionInput,
  type ContactFromPatientInput,
  type CreateContactInput,
  type CreateTaskInput,
  type LogCallInput,
  type OpenInquiryInput,
  type RescheduleInput,
  type SetAppointmentStatusInput,
} from "@/modules/crm/service";
import type { ContactLanguage, ReconciliationStatus } from "@/modules/crm/constants";
import { ForbiddenError } from "@/modules/permissions/service";

/** C1 (ADR-046): the CRM screens' server actions. Every change is checked and audited in the service. */

export type CrmActionResult = { ok: true; message: string; id?: string } | { ok: false; message: string };

async function dict(): Promise<CrmDict> {
  return CRM_DICTS[parseCrmLang((await cookies()).get(CRM_LANG_COOKIE)?.value)];
}

function failure(d: CrmDict, err: unknown): CrmActionResult {
  if (err instanceof ZodError) return { ok: false, message: fillCrm(d.checkForm, { m: err.issues[0]?.message ?? "" }) };
  if (err instanceof CrmError) {
    const key = `err_${err.key ?? ""}`;
    return { ok: false, message: key in d ? d[key as CrmDictKey] : err.message };
  }
  if (err instanceof ForbiddenError) return { ok: false, message: d.forbidden };
  console.error("crm action failed", err);
  return { ok: false, message: d.failed };
}

const clock = () => ({ timeZone: getEnv().APP_TIME_ZONE });

async function run(fn: (actor: Awaited<ReturnType<typeof requireActor>>) => Promise<string | void>): Promise<CrmActionResult> {
  const actor = await requireActor();
  const d = await dict();
  try {
    const id = await fn(actor);
    revalidatePath("/crm", "layout");
    return { ok: true, message: d.saved, ...(id ? { id } : {}) };
  } catch (err) {
    return failure(d, err);
  }
}

export async function setCrmLanguageAction(lang: string): Promise<void> {
  await requireActor();
  (await cookies()).set(CRM_LANG_COOKIE, parseCrmLang(lang), { path: "/", sameSite: "lax", httpOnly: true, maxAge: 60 * 60 * 24 * 365 });
  revalidatePath("/crm", "layout");
}

export async function createContactAction(input: CreateContactInput): Promise<CrmActionResult> {
  return run(async (actor) => (await createContact(getDb(), actor, input, clock())).id);
}

export async function contactFromPatientAction(input: ContactFromPatientInput): Promise<CrmActionResult> {
  return run(async (actor) => (await createContactFromPatient(getDb(), actor, input, clock())).id);
}

export async function openInquiryAction(input: OpenInquiryInput): Promise<CrmActionResult> {
  return run(async (actor) => (await openInquiry(getDb(), actor, input, clock())).id);
}

export async function logCallAction(input: LogCallInput): Promise<CrmActionResult> {
  return run(async (actor) => (await logCall(getDb(), actor, input, clock())).id);
}

export async function setOwnerAction(input: { contactId: string; expectedVersion: number; ownerUserId: string | null }): Promise<CrmActionResult> {
  return run((actor) => setContactOwner(getDb(), actor, input));
}

export async function setNoMarketingAction(input: { contactId: string; expectedVersion: number; noMarketing: boolean }): Promise<CrmActionResult> {
  return run((actor) => setNoMarketing(getDb(), actor, input));
}

export async function updateContactAction(input: { contactId: string; expectedVersion: number; fullName: string; language: ContactLanguage }): Promise<CrmActionResult> {
  return run((actor) => updateContact(getDb(), actor, input));
}

export async function linkPatientAction(input: { contactId: string; expectedVersion: number; patientId: string | null }): Promise<CrmActionResult> {
  return run((actor) => linkContactPatient(getDb(), actor, input));
}

export async function requestTransferAction(input: { inquiryId: string; expectedVersion: number; toBranchId: string }): Promise<CrmActionResult> {
  return run((actor) => requestBranchTransfer(getDb(), actor, input));
}

export async function resolveTransferAction(input: { inquiryId: string; expectedVersion: number; accept: boolean }): Promise<CrmActionResult> {
  return run((actor) => resolveBranchTransfer(getDb(), actor, input));
}

export async function missedCallAction(input: { id: string; phone: string }): Promise<CrmActionResult> {
  return run(async (actor) => (await recordMissedCall(getDb(), actor, input)).id);
}

export async function dismissMissedAction(input: { id: string }): Promise<CrmActionResult> {
  return run((actor) => dismissMissedCall(getDb(), actor, input));
}

export async function appointmentStatusAction(input: SetAppointmentStatusInput): Promise<CrmActionResult> {
  return run(async (actor) => {
    await setAppointmentStatus(getDb(), actor, input);
  });
}

export async function reconcileAction(input: { id: string; expectedVersion: number; reconciliation: ReconciliationStatus }): Promise<CrmActionResult> {
  return run((actor) => setReconciliation(getDb(), actor, input));
}

export async function rescheduleAction(input: RescheduleInput): Promise<CrmActionResult> {
  return run(async (actor) => (await rescheduleAppointment(getDb(), actor, input, clock())).id);
}

export async function createTaskAction(input: CreateTaskInput): Promise<CrmActionResult> {
  return run(async (actor) => (await createTask(getDb(), actor, input, clock())).id);
}

export async function completeTaskAction(input: { id: string; expectedVersion: number; cancel?: boolean; note?: string | null }): Promise<CrmActionResult> {
  return run((actor) => completeTask(getDb(), actor, input));
}

export async function addOptionAction(input: AddCrmOptionInput): Promise<CrmActionResult> {
  return run(async (actor) => (await addCrmOption(getDb(), actor, input)).id);
}

export async function setOptionActiveAction(input: { id: string; isActive: boolean }): Promise<CrmActionResult> {
  return run((actor) => setCrmOptionActive(getDb(), actor, input));
}
