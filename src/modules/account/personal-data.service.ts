import { AccountError } from "./account-preferences.js";
import { PrismaPersonalDataStore, type PersonalDataStore, type PersonalPatch, type PersonalScope } from "./personal-data.store.js";
import { normalizePersonalCpf, personalDataDeadline } from "../core-saas/services/personal-data.js";

export class PersonalDataService {
  constructor(private readonly store: PersonalDataStore) {}
  async patch(scope: PersonalScope, input: unknown) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new AccountError(422, "invalid_personal_data", "invalid_personal_data", "Dados inválidos.");
    const body = input as Record<string, unknown>;
    const patch: PersonalPatch = {};
    if (body.cpf !== undefined) {
      try { if (typeof body.cpf !== "string") throw new Error(); patch.cpf = normalizePersonalCpf(body.cpf); }
      catch { throw new AccountError(422, "cpf_invalido", "cpf_invalido", "CPF inválido."); }
    }
    for (const field of ["phone", "name", "email"] as const) {
      if (body[field] !== undefined) {
        const value = body[field];
        if (typeof value !== "string" || !value.trim() || value.length > 255 || /[\r\n]/.test(value)) throw new AccountError(422, "invalid_personal_data", "invalid_personal_data", "Dados inválidos.");
        if (field === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) throw new AccountError(422, "invalid_personal_data", "invalid_personal_data", "Dados inválidos.");
        patch[field] = value.trim();
      }
    }
    if (!Object.keys(patch).length) throw new AccountError(422, "invalid_personal_data", "invalid_personal_data", "Dados inválidos.");
    let saved;
    try { saved = await this.store.patch(scope, patch); }
    catch (error) {
      if (error instanceof Error && error.message === "cpf_already_used") throw new AccountError(409, "cpf_already_used", "cpf_already_used", "CPF já utilizado.");
      throw error;
    }
    if (!saved) throw new AccountError(404, "NOT_FOUND", "account_not_found", "Conta não encontrada.");
    const falta = [!saved.cpf && "cpf", !saved.phone && "phone", !saved.nameConfirmedAt && "name", !saved.emailConfirmedAt && "email"].filter((value): value is string => typeof value === "string");
    return { completed: !!saved.completedAt, personalData: { falta, ...personalDataDeadline(saved.completedAt ? null : saved.clockStartedAt, new Date()) } };
  }
}
let service: PersonalDataService | undefined;
export async function getPersonalDataService(): Promise<PersonalDataService> {
  if (!service) {
    service = new PersonalDataService({ patch: async (scope, patch) => {
      const { prisma } = await import("../../database/prisma.js");
      return new PrismaPersonalDataStore(prisma).patch(scope, patch);
    } });
  }
  return service;
}
