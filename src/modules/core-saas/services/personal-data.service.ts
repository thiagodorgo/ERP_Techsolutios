import { env } from "../../../config/env.js";
import { withTenantRls } from "../../../database/rls.js";
import { isValidCpf } from "../../parties/party.validators.js";
import { canReadUserTarget, isSamePerson } from "../access-scope/user-access-scope.js";
import { resolveUsersReach } from "../access-scope/user-target-reach.js";
import { personalDataDeadline } from "./personal-data.js";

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
