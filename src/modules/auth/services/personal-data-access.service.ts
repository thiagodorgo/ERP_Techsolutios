import { env } from "../../../config/env.js";

// B-CAD-PESSOAL — quem ainda deve dados pessoais, com o prazo vencido, só acessa a tela de completá-los. Quem chama é
// o portão (`attachAuthenticatedActor`), UMA vez por requisição (memo no portão).
//
// Devolve `true` quando a pessoa está bloqueada. No modo memória não há o que consultar. Falha da consulta LANÇA: o
// portão responde 503, nunca libera e nunca derruba a sessão.
//
// O banco entra por `import()` DENTRO de `check`, como em `session-liveness.service.ts`: `src/database/prisma.ts` lança
// no import sem `DATABASE_URL`, e o portão não pode abrir o banco no modo memória.
export type PersonalDataAccessInput = { readonly tenantId: string; readonly userId: string };

async function check(input: PersonalDataAccessInput): Promise<boolean> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return false;
  }

  const [{ prisma }, { withTenantRls }, { personalDataStatusInTransaction }] = await Promise.all([
    import("../../../database/prisma.js"),
    import("../../../database/rls.js"),
    import("../../account/personal-data.store.js"),
  ]);
  const status = await withTenantRls(prisma, input.tenantId, (tx) => personalDataStatusInTransaction(tx, input, new Date(), false));

  return Boolean(status?.bloqueado);
}

// Objeto exportado (não a função solta): o portão chama `personalDataAccess.check(...)` e o teste troca a conferência.
export const personalDataAccess = { check };
