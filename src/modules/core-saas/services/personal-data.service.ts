import { env } from "../../../config/env.js";
import { withTenantRls } from "../../../database/rls.js";
import { AccountError } from "../../account/account-preferences.js";
import { patchManagedPersonalData } from "../../account/personal-data.service.js";
import { isValidCpf } from "../../parties/party.validators.js";
import { canManageUserTarget, canReadUserTarget, isSamePerson } from "../access-scope/user-access-scope.js";
import { resolveUsersReach } from "../access-scope/user-target-reach.js";
import { CoreSaasError } from "../types/core-saas.types.js";
import { personalDataDeadline } from "./personal-data.js";
import { targetNotManageableError } from "./tenant-admin-guard.js";

const USER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function completePersonalDataWithinReach(
  actor: { tenantId: string; userId: string },
  userId: string,
  input: unknown,
) {
  const notFound = () => new CoreSaasError(404, "NOT_FOUND", "user_not_found", "User was not found for this organization.");
  if (env.CORE_SAAS_PERSISTENCE !== "prisma" || !USER_UUID.test(userId)) throw notFound();

  try {
    return await patchManagedPersonalData({ tenantId: actor.tenantId, userId: userId.toLowerCase() }, input, {
      userId: actor.userId,
      assertManages: async (tx, targetUserId) => {
        const reach = await resolveUsersReach({
          tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [targetUserId],
        }, tx);
        const targetScope = reach.scopeOf(targetUserId);
        const sameUser = isSamePerson(targetUserId, actor.userId);
        if (!canReadUserTarget(reach.actorScope, targetScope, sameUser)) throw notFound();
        if (!canManageUserTarget(reach.actorScope, targetScope, sameUser)) throw targetNotManageableError();
      },
    });
  } catch (error) {
    if (error instanceof AccountError && error.reason === "account_not_found") throw notFound();
    throw error;
  }
}

export async function personalDataStatusWithinReach(actor: { tenantId: string; userId: string }) {
  // A marca de pendência do legado é persistida apenas no Prisma.
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return [];

  const { tenantId, userId: actorUserId } = actor;
  const database = await import("../../../database/prisma.js");
  const client = (globalThis as { prisma?: typeof database.prisma }).prisma ?? database.prisma;
  return withTenantRls(client, tenantId, async (tx) => {
    const pending = { personal_data_origin: "legacy", personal_data_completed_at: null };
    const candidates = await tx.user.findMany({ where: { tenant_id: tenantId, ...pending }, select: { id: true } });
    const ids = candidates.map(({ id }) => id);
    if (ids.length === 0) return [];

    const reach = await resolveUsersReach({ tenantId, actorUserId, userIds: ids }, tx);
    const visibleIds = ids.filter((id) => canReadUserTarget(reach.actorScope, reach.scopeOf(id), isSamePerson(id, actorUserId)));
    if (visibleIds.length === 0) return [];

    const rows = await tx.user.findMany({
      where: { tenant_id: tenantId, ...pending, id: { in: visibleIds } },
      select: {
        id: true,
        document_key: true,
        phone: true,
        personal_data_clock_started_at: true,
        personal_data_name_confirmed_at: true,
        personal_data_email_confirmed_at: true,
      },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
    });

    const now = new Date();
    return rows.map((row) => {
      const cpf = row.document_key?.replace(/[. -]/g, "") ?? "";
      const falta: string[] = [];
      if (!isValidCpf(cpf)) falta.push("cpf");
      if (!row.phone?.trim()) falta.push("phone");
      if (!row.personal_data_name_confirmed_at) falta.push("name");
      if (!row.personal_data_email_confirmed_at) falta.push("email");

      // Sem login, o início permanece nulo e a pendência aparece sem prazo.
      return { userId: row.id, falta, ...personalDataDeadline(row.personal_data_clock_started_at, now) };
    });
  }, { isolationLevel: "RepeatableRead" });
}
