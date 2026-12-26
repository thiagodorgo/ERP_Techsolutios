import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { personalDataDeadline } from "../core-saas/services/personal-data.js";
import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";

export type PersonalScope = { tenantId: string; userId: string };
export type PersonalPatch = { cpf?: string; phone?: string; name?: string; email?: string };
export type PersonalRecord = PersonalScope & { name: string; email: string; origin: string | null; cpf: string | null; phone: string | null; clockStartedAt: Date | null; completedAt: Date | null; nameConfirmedAt: Date | null; emailConfirmedAt: Date | null };
export type PersonalSession = { accessToken: string; access_token: string; expiresIn: number; roles: string[]; permissions: string[]; must_change_password: boolean };
export type PersonalFinalize = (record: PersonalRecord, tx?: Prisma.TransactionClient) => Promise<PersonalSession>;
export type SavedPersonalRecord = PersonalRecord & { session?: PersonalSession };
export interface PersonalDataStore {
  patch(scope: PersonalScope, patch: PersonalPatch, finalize?: PersonalFinalize): Promise<SavedPersonalRecord | null>;
}
export class MemoryPersonalDataStore implements PersonalDataStore {
  private readonly rows = new Map<string, PersonalRecord>();
  private key(scope: PersonalScope): string { return `${scope.tenantId}:${scope.userId}`; }
  seed(row: PersonalScope & { name: string; email: string; origin: string | null }): void {
    this.rows.set(this.key(row), { ...row, cpf: null, phone: null, clockStartedAt: null, completedAt: null, nameConfirmedAt: null, emailConfirmedAt: null });
  }
  async beginSession(scope: PersonalScope, now: Date) {
    const row = this.rows.get(this.key(scope));
    if (!row || row.origin !== "legacy" || row.completedAt) return null;
    row.clockStartedAt ??= now;
    return personalDataDeadline(row.clockStartedAt, now);
  }
  async patch(scope: PersonalScope, patch: PersonalPatch, finalize?: PersonalFinalize): Promise<SavedPersonalRecord | null> {
    const row = this.rows.get(this.key(scope));
    if (!row) return null;
    if (patch.cpf && [...this.rows.values()].some(other => other.tenantId === scope.tenantId && other.userId !== scope.userId && other.cpf === patch.cpf)) throw new Error("cpf_already_used");
    const updated = { ...row, cpf: patch.cpf ?? row.cpf, phone: patch.phone ?? row.phone, name: patch.name ?? row.name, email: patch.email ?? row.email, nameConfirmedAt: patch.name ? new Date() : row.nameConfirmedAt, emailConfirmedAt: patch.email ? new Date() : row.emailConfirmedAt };
    if (updated.cpf && updated.phone && updated.nameConfirmedAt && updated.emailConfirmedAt) updated.completedAt = updated.completedAt ?? new Date();
    const session = updated.completedAt && finalize ? await finalize(updated) : undefined;
    this.rows.set(this.key(scope), updated);
    return { ...updated, ...(session ? { session } : {}) };
  }
}
export class PrismaPersonalDataStore implements PersonalDataStore {
  constructor(private readonly prisma: PrismaClient) {}
  async patch(scope: PersonalScope, patch: PersonalPatch, finalize?: PersonalFinalize): Promise<SavedPersonalRecord | null> {
    const result = await withTenantRls(this.prisma, scope.tenantId, async tx => {
      await acquireNamedLockExclusive(tx, `personal-data:${scope.tenantId}`);
      const row = await tx.user.findFirst({ where: { id: scope.userId, tenant_id: scope.tenantId }, select: { id: true, tenant_id: true, name: true, email: true, document_key: true, phone: true, personal_data_origin: true, personal_data_clock_started_at: true, personal_data_completed_at: true } });
      if (!row) return null;
      if (patch.cpf) {
        const duplicate = await tx.user.findFirst({ where: { tenant_id: scope.tenantId, document_key: patch.cpf, id: { not: scope.userId } }, select: { id: true } });
        if (duplicate) {
          await tx.auditLog.create({ data: { tenant_id: scope.tenantId, actor_user_id: scope.userId, action: "account.personal_data_duplicate_cpf", entity: "user", entity_id: scope.userId, metadata: {} } });
          return "duplicate" as const;
        }
      }
      const confirmations = await tx.$queryRaw<Array<{ name_at: Date | null; email_at: Date | null; blocked_at: Date | null }>>`SELECT personal_data_name_confirmed_at AS name_at, personal_data_email_confirmed_at AS email_at FROM users WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${scope.userId}::uuid`;
      const nameConfirmedAt = patch.name ? new Date() : confirmations[0]?.name_at ?? null;
      const emailConfirmedAt = patch.email ? new Date() : confirmations[0]?.email_at ?? null;
      const cpf = patch.cpf ?? row.document_key;
      const phone = patch.phone ?? row.phone;
      const completedAt = cpf && phone && nameConfirmedAt && emailConfirmedAt ? row.personal_data_completed_at ?? new Date() : null;
      if (patch.email && patch.email !== row.email) {
        await tx.localAuthCredential.updateMany({ where: { tenant_id: scope.tenantId, user_id: scope.userId }, data: { email: patch.email } });
      }
      const saved = await tx.user.update({ where: { id: row.id }, data: { document_key: cpf, phone, name: patch.name ?? row.name, email: patch.email ?? row.email, personal_data_completed_at: completedAt } });
      await tx.$executeRaw`UPDATE users SET personal_data_name_confirmed_at = ${nameConfirmedAt}, personal_data_email_confirmed_at = ${emailConfirmedAt} WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${scope.userId}::uuid`;
      await tx.auditLog.create({ data: { tenant_id: scope.tenantId, actor_user_id: scope.userId, action: "account.personal_data_updated", entity: "user", entity_id: scope.userId, metadata: { completed: !!completedAt } } });
      const record: PersonalRecord = { tenantId: saved.tenant_id, userId: saved.id, name: saved.name, email: saved.email, origin: saved.personal_data_origin, cpf: saved.document_key, phone: saved.phone, clockStartedAt: saved.personal_data_clock_started_at, completedAt: saved.personal_data_completed_at, nameConfirmedAt, emailConfirmedAt };
      const session = completedAt && finalize ? await finalize(record, tx) : undefined;
      return { ...record, ...(session ? { session } : {}) };
    }).catch(async (error: unknown) => {
      if (!isCpfUniqueViolation(error)) throw error;
      await withTenantRls(this.prisma, scope.tenantId, tx => tx.auditLog.create({ data: { tenant_id: scope.tenantId, actor_user_id: scope.userId, action: "account.personal_data_duplicate_cpf", entity: "user", entity_id: scope.userId, metadata: {} } }));
      return "duplicate" as const;
    });
    if (result === "duplicate") throw new Error("cpf_already_used");
    return result;
  }
}

export function isCpfUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: unknown; meta?: { modelName?: unknown; target?: unknown; driverAdapterError?: { cause?: { originalMessage?: unknown; constraint?: { fields?: unknown } } } } };
  if (e.code !== "P2002" || e.meta?.modelName !== "User") return false;
  const cause = e.meta.driverAdapterError?.cause;
  const fields = cause?.constraint?.fields ?? e.meta.target;
  if (Array.isArray(fields)) return fields.includes("document_key");
  return typeof cause?.originalMessage === "string" && cause.originalMessage.includes("users_tenant_id_document_key_key");
}

export type PersonalDataStatus = { falta: string[]; prazoEm: string | null; bloqueado: boolean };
export async function personalDataStatusInTransaction(tx: Prisma.TransactionClient, scope: PersonalScope, now: Date, start: boolean): Promise<PersonalDataStatus | null> {
  if (start) {
    const updated = await tx.user.updateMany({ where: { id: scope.userId, tenant_id: scope.tenantId, personal_data_origin: "legacy", personal_data_completed_at: null, personal_data_clock_started_at: null }, data: { personal_data_clock_started_at: now } });
    if (updated.count) await tx.auditLog.create({ data: { tenant_id: scope.tenantId, actor_user_id: scope.userId, action: "account.personal_data_clock_started", entity: "user", entity_id: scope.userId, metadata: {} } });
  }
  const rows = await tx.$queryRaw<Array<{ origin: string | null; cpf: string | null; phone: string | null; started_at: Date | null; completed_at: Date | null; name_at: Date | null; email_at: Date | null; blocked_at: Date | null }>>`
    SELECT personal_data_origin AS origin, document_key AS cpf, phone, personal_data_clock_started_at AS started_at, personal_data_completed_at AS completed_at, personal_data_name_confirmed_at AS name_at, personal_data_email_confirmed_at AS email_at, personal_data_blocked_at AS blocked_at
    FROM users WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${scope.userId}::uuid`;
  const row = rows[0];
  if (!row || row.origin !== "legacy" || row.completed_at) return null;
  const falta = [!row.cpf && "cpf", !row.phone && "phone", !row.name_at && "name", !row.email_at && "email"].filter((v): v is string => typeof v === "string");
  const deadline = personalDataDeadline(row.started_at, now);
  if (deadline.bloqueado && !row.blocked_at) {
    const blocked = await tx.$queryRaw<Array<{ id: string }>>`UPDATE users SET personal_data_blocked_at = ${now} WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${scope.userId}::uuid AND personal_data_origin = 'legacy' AND personal_data_completed_at IS NULL AND personal_data_blocked_at IS NULL RETURNING id`;
    if (blocked.length) await tx.auditLog.create({ data: { tenant_id: scope.tenantId, actor_user_id: scope.userId, action: "account.personal_data_restricted", entity: "user", entity_id: scope.userId, metadata: {} } });
  }
  return { falta, ...deadline };
}
