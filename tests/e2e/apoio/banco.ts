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

// B-REQUISITOS-DE-CRIACAO — toda OS nasce num pátio, e a semente não traz nenhum. O preparo dá um à organização do
// administrador demo, se ela não tiver: com um só, a tela o preenche. Só o estado de teste; nada de seed.
export async function garantirPatioDaDemonstracao(email: string): Promise<void> {
  const prisma = createE2ePrisma();

  try {
    const users = await prisma.user.findMany({ where: { email }, select: { tenant_id: true } });

    for (const { tenant_id } of users) {
      if ((await prisma.yard.count({ where: { tenant_id, active: true } })) > 0) continue;

      const branch =
        (await prisma.branch.findFirst({ where: { tenant_id, status: "active" }, orderBy: { created_at: "asc" }, select: { id: true } })) ??
        (await prisma.branch.create({ data: { tenant_id, name: "Filial E2E", code: "E2E" }, select: { id: true } }));
      await prisma.yard.create({ data: { tenant_id, branch_id: branch.id, name: "Pátio E2E", address: "Endereço E2E" } });
    }
  } finally {
    await prisma.$disconnect();
  }
}
