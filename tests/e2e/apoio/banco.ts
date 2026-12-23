import { createPrismaClient } from "../../../src/database/pg-connection.js";

export const e2eDatabaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5432/erp_techsolutions?schema=public";

export function createE2ePrisma() {
  return createPrismaClient(e2eDatabaseUrl);
}

// B-LEG-M11-05F (E3-2b) — zera o cadastro de 2º fator do usuário demo, para o caso de cadastro pela
// interface partir do estado "ainda não cadastrou". Só o estado de teste; nada de seed.
export async function resetSecondFactorEnrollment(tenantId: string, email: string): Promise<void> {
  const prisma = createE2ePrisma();

  try {
    const user = await prisma.user.findFirst({ where: { tenant_id: tenantId, email }, select: { id: true } });

    if (!user) return;

    await prisma.mfaRecoveryCode.deleteMany({ where: { tenant_id: tenantId, user_id: user.id } });
    await prisma.mfaLoginChallenge.deleteMany({ where: { tenant_id: tenantId, user_id: user.id } });
    await prisma.mfaEnrollment.deleteMany({ where: { tenant_id: tenantId, user_id: user.id } });
  } finally {
    await prisma.$disconnect();
  }
}
