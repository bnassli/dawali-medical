import { redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/auth/current-actor";
import { PERMISSIONS } from "@/modules/permissions/constants";

export default async function RootPage() {
  // C1 (ADR-046): the call center starts on the CRM; everyone else on Patients.
  const actor = await getCurrentActor();
  if (actor && actor.permissions.has(PERMISSIONS.CRM_WRITE) && !actor.permissions.has(PERMISSIONS.VISIT_READ)) {
    redirect("/crm");
  }
  redirect("/patients");
}
