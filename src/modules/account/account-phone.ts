import { withTenantRls } from "../../database/rls.js";
import type { AccountActor } from "./account.service.js";

export async function readOwnPhone({ tenantId, userId }: Pick<AccountActor, "tenantId" | "userId">): Promise<{ phone?: string }> {
  const { prisma } = await import("../../database/prisma.js");
  const profile = await withTenantRls(prisma, tenantId, (tx) => tx.operatorProfile.findFirst({
    where: { tenant_id: tenantId, user_id: userId, is_active: true },
    select: { phone: true },
  }));

  return profile?.phone == null ? {} : { phone: profile.phone };
}
