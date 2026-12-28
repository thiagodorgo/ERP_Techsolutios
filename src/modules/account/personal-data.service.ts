import { AccountError } from "./account-preferences.js";
import { PrismaPersonalDataStore, type PersonalDataManager, type PersonalDataStore, type PersonalPatch, type PersonalScope, type PersonalRecord, type PersonalSession } from "./personal-data.store.js";
import type { Prisma } from "@prisma/client";
import { signAccessToken, getAccessTokenExpiresInSeconds } from "../auth/services/jwt.service.js";
import { resolveAccessTokenScope } from "../auth/services/access-token-scope.js";
import { resolveKnownRolePermissions } from "../auth/auth-runtime.js";
import { normalizePersonalCpf, personalDataDeadline } from "../core-saas/services/personal-data.js";

type SessionScope = PersonalScope & { sessionId?: string };
type SessionPreparer = (record: PersonalRecord, tx: Prisma.TransactionClient | undefined, scope: SessionScope) => Promise<PersonalSession>;
const prepareSession: SessionPreparer = async (record, tx, scope) => {
  if (!tx) throw new Error("personal_data_session_unavailable");
  const assignments = await tx.userRoleAssignment.findMany({ where: { tenant_id: scope.tenantId, user_id: scope.userId }, select: { role: { select: { key: true } } } });
  const roles = [...new Set(assignments.map(row => row.role.key))];
  const credential = await tx.localAuthCredential.findFirst({ where: { tenant_id: scope.tenantId, user_id: scope.userId }, select: { must_change_password: true } });
  const access = resolveAccessTokenScope(credential?.must_change_password === true, roles);
  const token = await signAccessToken({ user_id: scope.userId, tenant_id: scope.tenantId, email: record.email, roles: access.roles, ...(access.scope ? { scope: access.scope } : {}), session_id: scope.sessionId });
  return { accessToken: token, access_token: token, expiresIn: getAccessTokenExpiresInSeconds(), roles: [...access.roles], permissions: access.restricted ? [] : resolveKnownRolePermissions(access.roles), must_change_password: access.scope === "password_change" };
};
function parsePersonalPatch(input: unknown): PersonalPatch {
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
      patch[field] = value.trim();
    }
  }
  if (!Object.keys(patch).length) throw new AccountError(422, "invalid_personal_data", "invalid_personal_data", "Dados inválidos.");
  return patch;
}

async function savePersonalData(input: unknown, persist: (patch: PersonalPatch) => ReturnType<PersonalDataStore["patch"]>) {
  const patch = parsePersonalPatch(input);
  let saved;
  try { saved = await persist(patch); }
  catch (error) {
    if (error instanceof Error && error.message === "cpf_already_used") throw new AccountError(409, "cpf_already_used", "cpf_already_used", "CPF já utilizado.");
    if (error instanceof Error && error.message === "personal_data_not_pending") throw new AccountError(409, "personal_data_not_pending", "personal_data_not_pending", "Não há dados pessoais a completar.");
    if (error instanceof Error && error.message === "email_confirmation_mismatch") throw new AccountError(422, "email_confirmation_mismatch", "email_confirmation_mismatch", "O e-mail informado não é o e-mail atual da conta.");
    if (error instanceof Error && error.message === "personal_data_login_already_configured") {
      throw new AccountError(409, "personal_data_login_already_configured", "personal_data_login_already_configured", "A conta já tem credencial de login.");
    }
    throw error;
  }
  if (!saved) throw new AccountError(404, "NOT_FOUND", "account_not_found", "Conta não encontrada.");
  const falta = [!saved.cpf && "cpf", !saved.phone && "phone", !saved.nameConfirmedAt && "name", !saved.emailConfirmedAt && "email"].filter((value): value is string => typeof value === "string");
  return { completed: !!saved.completedAt, ...(saved.session ? { session: saved.session } : {}), personalData: { falta, ...personalDataDeadline(saved.completedAt ? null : saved.clockStartedAt, new Date()) } };
}

export class PersonalDataService {
  constructor(private readonly store: PersonalDataStore, private readonly prepare: SessionPreparer = prepareSession) {}

  async patch(scope: SessionScope, input: unknown) {
    return savePersonalData(input, (patch) => this.store.patch(scope, patch, (record, tx) => this.prepare(record, tx, scope)));
  }
}

export async function patchManagedPersonalData(scope: PersonalScope, input: unknown, manager: PersonalDataManager) {
  const { prisma } = await import("../../database/prisma.js");
  const store = new PrismaPersonalDataStore((globalThis as { prisma?: typeof prisma }).prisma ?? prisma);
  return savePersonalData(input, (patch) => store.patchAsManager(scope, patch, manager));
}

let service: PersonalDataService | undefined;
export async function getPersonalDataService(): Promise<PersonalDataService> {
  if (!service) {
    service = new PersonalDataService({ patch: async (scope, patch, finalize) => {
      const { prisma } = await import("../../database/prisma.js");
      return new PrismaPersonalDataStore(prisma).patch(scope, patch, finalize);
    } });
  }
  return service;
}
