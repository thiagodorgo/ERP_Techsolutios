import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";

export type PersonalScope = { tenantId: string; userId: string };
export type PersonalPatch = { cpf?: string; phone?: string };
export type PersonalRecord = PersonalScope & { name: string; email: string; origin: string | null; cpf: string | null; phone: string | null; clockStartedAt: Date | null; completedAt: Date | null };
export interface PersonalDataStore {
  patch(scope: PersonalScope, patch: PersonalPatch): Promise<PersonalRecord | null>;
}
export class MemoryPersonalDataStore implements PersonalDataStore {
  private readonly rows = new Map<string, PersonalRecord>();
  private key(scope: PersonalScope): string { return `${scope.tenantId}:${scope.userId}`; }
  seed(row: PersonalScope & { name: string; email: string; origin: string | null }): void {
    this.rows.set(this.key(row), { ...row, cpf: null, phone: null, clockStartedAt: null, completedAt: null });
  }
  async patch(scope: PersonalScope, patch: PersonalPatch): Promise<PersonalRecord | null> {
    const row = this.rows.get(this.key(scope));
    if (!row) return null;
    if (patch.cpf && [...this.rows.values()].some(other => other.tenantId === scope.tenantId && other.userId !== scope.userId && other.cpf === patch.cpf)) throw new Error("cpf_already_used");
    const updated = { ...row, cpf: patch.cpf ?? row.cpf, phone: patch.phone ?? row.phone };
    if (updated.cpf && updated.phone && updated.name.trim() && updated.email.trim()) updated.completedAt = updated.completedAt ?? new Date();
    this.rows.set(this.key(scope), updated);
    return { ...updated };
  }
}
export class PrismaPersonalDataStore implements PersonalDataStore {
  constructor(private readonly prisma: PrismaClient) {}
  async patch(scope: PersonalScope, patch: PersonalPatch): Promise<PersonalRecord | null> {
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
      const cpf = patch.cpf ?? row.document_key;
      const phone = patch.phone ?? row.phone;
      const completedAt = cpf && phone && row.name.trim() && row.email.trim() ? row.personal_data_completed_at ?? new Date() : null;
      const saved = await tx.user.update({ where: { id: row.id }, data: { document_key: cpf, phone, personal_data_completed_at: completedAt } });
      await tx.auditLog.create({ data: { tenant_id: scope.tenantId, actor_user_id: scope.userId, action: "account.personal_data_updated", entity: "user", entity_id: scope.userId, metadata: { completed: !!completedAt } } });
      return { tenantId: saved.tenant_id, userId: saved.id, name: saved.name, email: saved.email, origin: saved.personal_data_origin, cpf: saved.document_key, phone: saved.phone, clockStartedAt: saved.personal_data_clock_started_at, completedAt: saved.personal_data_completed_at };
    });
    if (result === "duplicate") throw new Error("cpf_already_used");
    return result;
  }
}
