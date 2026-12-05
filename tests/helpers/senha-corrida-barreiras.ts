import type { Prisma } from "@prisma/client";

import type { SessaoRealHarness } from "./users-seg-desativado-sessao.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-07 · VOLTA do PR #712 (estudo-falha-pr712-1, A7/A8) — as barreiras das corridas de senha.
//
// As suítes `-db` rodam em paralelo no MESMO banco (scripts/run-postgres-tests.mjs, 4 arquivos por vez;
// `npm test` no job `backend`). Uma barreira que segura um recurso GLOBAL do banco (a linha de sistema de
// `roles`, a tabela inteira `user_creation_log`, a tabela inteira `auth_identity_link_events`) para TODA
// criação e TODA concessão de TODAS as suítes ao lado; o orçamento do produto (2 s de trava,
// USER_CREATION_BUDGET) estoura e a vizinha recebe 503 `creation_unavailable` (GR6 e K1 no push 47223599526).
//
// Este arquivo é a fonte única das barreiras: `bapporg2s_senha-corrida-db.test.ts` monta as suas por aqui, e
// `bapporg2s_barreira-isolada-db.test.ts` prova, com a barreira montada exatamente assim, que a criação e a
// concessão de OUTRO cenário não ficam bloqueadas por ela.
// -----------------------------------------------------------------------------------------------

export type Barreira = {
  /** pid do backend que segura a barreira (o "bloqueado por" das esperas). */
  readonly pid: number;
  /** Solta a barreira; `fim` resolve quando a transação dela terminou. */
  readonly soltar: () => void;
  readonly fim: Promise<void>;
};

type Admin = SessaoRealHarness["admin"];

// A barreira que precisa sumir sem deixar linha (a `em_curso` do e-mail) termina em ROLLBACK: o `segurar` grava, o
// `solta` chega, e a transação cai por este erro, que `fim` engole. Qualquer outro erro atravessa.
class BarreiraDesfeita extends Error {}

async function montar(
  admin: Admin,
  segurar: (tx: Prisma.TransactionClient) => Promise<void>,
  options: { readonly desfazer?: boolean } = {},
): Promise<Barreira> {
  let soltar!: () => void;
  const solta = new Promise<void>((resolve) => { soltar = resolve; });
  let pronta!: (pid: number) => void;
  let falhou!: (error: unknown) => void;
  const montada = new Promise<number>((resolve, reject) => { pronta = resolve; falhou = reject; });
  const fim = admin
    .$transaction(async (tx) => {
      await segurar(tx);
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      pronta(Number(pid));
      await solta;
      if (options.desfazer) throw new BarreiraDesfeita("a barreira desfaz o que gravou");
    }, { timeout: 60_000 })
    .then(
      () => undefined,
      (error: unknown) => {
        if (error instanceof BarreiraDesfeita) return undefined;
        throw error;
      },
    );
  fim.catch(falhou);
  const pid = await montada;
  return { pid, soltar, fim };
}

// A linha da IDENTIDADE da família (`auth_identities`), travada com FOR UPDATE. Ela é só da família: cada
// `novaFamilia` cria a sua. A concessão a toca pela primeira vez no vínculo do par novo (`createForPair`, a
// checagem da FK `identity_id` pede FOR KEY SHARE), DEPOIS de ler a origem com FOR SHARE; a religação, ao mover o
// vínculo provado para a identidade do ator (`moveToIdentity`, a mesma FK). A redefinição e a troca de senha não
// tocam a linha. Linha nenhuma travada = barreira vazia: falha aqui, nunca vira teste sem barreira.
async function travarIdentidade(tx: Prisma.TransactionClient, identityId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id::text AS id FROM auth_identities WHERE id = ${identityId}::uuid FOR UPDATE`;
  if (rows.length !== 1) throw new Error(`barreira vazia: identidade ${identityId} não encontrada`);
}

/**
 * Para a concessão da família DEPOIS de ela ler a origem com FOR SHARE (no vínculo do par novo), sem tocar recurso
 * de outra família. Era a linha de sistema `roles.key = 'field_technician'`, global (o 503 do GR6 e do K1).
 */
export function travarConcessaoAposOrigem(h: SessaoRealHarness, identityId: string): Promise<Barreira> {
  return montar(h.admin, (tx) => travarIdentidade(tx, identityId));
}

/**
 * Para a concessão da família na PRIMEIRA escrita: uma linha `em_curso` do MESMO e-mail, não confirmada. O índice
 * único parcial `user_creation_log_em_curso_key` faz a concessão esperar esta transação, como espera outra criação
 * do mesmo e-mail; ao soltar, a linha some (ROLLBACK) e a concessão segue. Era a tabela inteira, global.
 */
export function travarPrimeiraEscritaDoEmail(h: SessaoRealHarness, tenantId: string, email: string): Promise<Barreira> {
  return montar(
    h.admin,
    async (tx) => {
      const { creationEmailKey } = await import("../../src/modules/core-saas/services/user-creation-log.js");
      const inserted = await tx.$executeRaw`
        INSERT INTO user_creation_log (tenant_id, email_key, state) VALUES (${tenantId}::uuid, ${creationEmailKey(email)}, 'em_curso')
      `;
      if (inserted !== 1) throw new Error("barreira vazia: a linha em_curso não nasceu");
    },
    { desfazer: true },
  );
}

/**
 * Para a religação por um par do grupo DEPOIS de mover o vínculo (o UPDATE do vínculo espera a FK da identidade do
 * ator), antes de confirmar. Era a tabela inteira da trilha `auth_identity_link_events`, global.
 */
export function travarReligacaoAposMover(h: SessaoRealHarness, identityId: string): Promise<Barreira> {
  return montar(h.admin, (tx) => travarIdentidade(tx, identityId));
}
