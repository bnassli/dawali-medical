import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { crmOptions, permissions, rolePermissions, userRoles, users } from "@/db/schema";
import { writeAudit, type Tx } from "@/modules/audit/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { requirePermission } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import { CrmError, meta, optionalText, text } from "./common";
import { CRM_OPTION_LISTS, type CrmOptionList } from "./constants";

/** C1 (ADR-046): the values staff pick from — data, managed with crm.manage. */

export interface CrmOptionView {
  id: string;
  listCode: CrmOptionList;
  label: string;
  labelEn: string | null;
  groupLabel: string | null;
  /** A stable code for the few options the workflow recognises (CRM_OPTION_CODES). */
  code: string | null;
  isActive: boolean;
}

export async function listCrmOptions(db: Database, actor: ActorContext, opts: { includeInactive?: boolean } = {}): Promise<CrmOptionView[]> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "crm_option" });
  const rows = await db
    .select()
    .from(crmOptions)
    .where(opts.includeInactive ? undefined : eq(crmOptions.isActive, true))
    .orderBy(asc(crmOptions.listCode), asc(crmOptions.sortOrder), asc(crmOptions.label));
  return rows.map((r) => ({
    id: r.id,
    listCode: r.listCode as CrmOptionList,
    label: r.label,
    labelEn: r.labelEn,
    groupLabel: r.groupLabel,
    code: r.code,
    isActive: r.isActive,
  }));
}

/** An option of the given list; retired options are refused for new records. */
export async function requireOption(tx: Tx, id: string, list: CrmOptionList | CrmOptionList[]): Promise<CrmOptionView> {
  const lists = Array.isArray(list) ? list : [list];
  const [row] = await tx.select().from(crmOptions).where(and(eq(crmOptions.id, id), inArray(crmOptions.listCode, lists))).limit(1);
  if (!row || !row.isActive) throw new CrmError(`Unknown or retired ${lists.join("/")} option.`, "unknownOption");
  return { id: row.id, listCode: row.listCode as CrmOptionList, label: row.label, labelEn: row.labelEn, groupLabel: row.groupLabel, code: row.code, isActive: row.isActive };
}

export const addCrmOptionSchema = z.object({
  listCode: z.enum(CRM_OPTION_LISTS),
  label: text(120).min(1, "Write the option."),
  labelEn: optionalText(120),
  groupLabel: optionalText(120),
});
export type AddCrmOptionInput = z.input<typeof addCrmOptionSchema>;

export async function addCrmOption(db: Database, actor: ActorContext, raw: AddCrmOptionInput): Promise<CrmOptionView> {
  await requirePermission(db, actor, PERMISSIONS.CRM_MANAGE, { entityType: "crm_option" });
  const input = addCrmOptionSchema.parse(raw);
  return db.transaction(async (tx) => {
    const [dup] = await tx
      .select({ id: crmOptions.id })
      .from(crmOptions)
      .where(and(eq(crmOptions.listCode, input.listCode), sql`lower(${crmOptions.label}) = lower(${input.label})`))
      .limit(1);
    if (dup) throw new CrmError("This option already exists (it may be retired).", "duplicateOption");
    const [nextRow] = await tx
      .select({ next: sql<number>`coalesce(max(${crmOptions.sortOrder}), 0) + 10` })
      .from(crmOptions)
      .where(eq(crmOptions.listCode, input.listCode));
    const [row] = await tx
      .insert(crmOptions)
      .values({ ...input, sortOrder: Number(nextRow?.next ?? 10), createdBy: actor.userId })
      .returning();
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.option_add",
      entityType: "crm_option",
      entityId: row!.id,
      after: input,
      metadata: meta(actor),
    });
    return { id: row!.id, listCode: input.listCode, label: row!.label, labelEn: row!.labelEn, groupLabel: row!.groupLabel, code: null, isActive: true };
  });
}

export async function setCrmOptionActive(db: Database, actor: ActorContext, input: { id: string; isActive: boolean }): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_MANAGE, { entityType: "crm_option", entityId: input.id });
  const id = z.string().uuid().parse(input.id);
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(crmOptions).where(eq(crmOptions.id, id)).limit(1).for("update");
    if (!row) throw new CrmError("Unknown option.", "unknownOption");
    if (row.isActive === input.isActive) return;
    await tx.update(crmOptions).set({ isActive: input.isActive }).where(eq(crmOptions.id, id));
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: input.isActive ? "crm.option_reactivate" : "crm.option_retire",
      entityType: "crm_option",
      entityId: id,
      before: { isActive: row.isActive },
      after: { isActive: input.isActive },
      metadata: meta(actor),
    });
  });
}

export interface CrmAgentView {
  id: string;
  displayName: string;
}

/** Active users who can work on callers (owners to choose from). */
export async function listCrmAgents(db: Database, actor: ActorContext): Promise<CrmAgentView[]> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "user" });
  const rows = await db
    .selectDistinct({ id: users.id, displayName: users.displayName })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(and(eq(users.isActive, true), eq(permissions.code, PERMISSIONS.CRM_WRITE)))
    .orderBy(asc(users.displayName));
  return rows;
}
