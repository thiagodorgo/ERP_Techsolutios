import { RBAC_WRITE_LOCK_SQL } from "./rbac-table-locks.js";
import type { PrismaClient } from "@prisma/client";

import { DEFAULT_ROLES } from "../../src/modules/core-saas/permissions/catalog.js";

// -----------------------------------------------------------------------------------------------
// PAPEL GLOBAL (`roles.tenant_id IS NULL`) É ESTADO COMPARTILHADO ENTRE AS SUÍTES `-db`.
//
// O job `backend` roda os arquivos de teste em paralelo no MESMO banco, migrado e sem seed. Para ter o papel
// de catálogo de que precisa, cada suíte fazia por conta própria "procura; se faltar, cria; no fim, apaga o que
// criou". Só que o papel criado NÃO é dela: `scripts/provision-rbac.ts` (que `bapporg2s_concessao-db` e
// `bapporg2s_trava-rotas-db` executam contra o banco compartilhado) lê `roles WHERE tenant_id IS NULL`,
// REAPROVEITA a linha que encontrar e pendura nela as concessões do catálogo. Quando a suíte que criou a linha
// chega ao teardown e a apaga pelo `id`, leva junto (ON DELETE CASCADE de `role_permissions`) o que o
// provisionamento acabou de gravar — e a suíte que provisionou lê `null` no papel que acabou de "provisionar".
// Foi a main vermelha de 13/12: `B-APP-ORG-2S S2a` ("papel de sistema field_technician provisionado").
//
// A REGRA, num lugar só:
//   1. papel global nasce por `ensureSharedGlobalRole`, sob a MESMA trava consultiva do provisionamento
//      (`pg_advisory_xact_lock(20260863)`). Sem ela, o `UNIQUE (key, tenant_id)` não protege a linha de sistema
//      (dois NULL são distintos no PostgreSQL) e duas suítes criam DOIS papéis globais com a mesma chave;
//   2. papel global de chave PROVISIONADA (todo `DEFAULT_ROLES`, menos `platform_admin`) NUNCA é apagado por
//      teste: é catálogo, e quem o achou pode já tê-lo provisionado ou atribuído;
//   3. o que sobra (`platform_admin`, pseudo-papel que não pode ter linha sobrando, e chaves descartáveis de
//      teste) sai por `dropDisposableGlobalRoles`, sob a mesma trava e só se ninguém estiver atribuído a ele.
// -----------------------------------------------------------------------------------------------

/** A trava consultiva de `scripts/provision-rbac.ts` (`PROVISION_ADVISORY_LOCK`). Tem de ser a MESMA. */
export const RBAC_PROVISION_ADVISORY_LOCK = 20260863n;

/** `platform_admin` fica fora do provisionamento por contrato (pseudo-papel dos claims do JWT). */
const NOT_PROVISIONED_ROLE_KEYS: ReadonlySet<string> = new Set(["platform_admin"]);

/** As chaves que `scripts/provision-rbac.ts` cria e reaproveita como papel global (`PAPEIS_PROVISIONADOS`). */
export const PROVISIONED_GLOBAL_ROLE_KEYS: readonly string[] = (DEFAULT_ROLES as readonly string[]).filter(
  (key) => !NOT_PROVISIONED_ROLE_KEYS.has(key),
);

const provisionedKeySet: ReadonlySet<string> = new Set(PROVISIONED_GLOBAL_ROLE_KEYS);

export function isProvisionedGlobalRoleKey(key: string): boolean {
  return provisionedKeySet.has(key);
}

type AdminClient = Pick<PrismaClient, "$transaction">;

const TX_OPTIONS = { maxWait: 30_000, timeout: 60_000 } as const;

// A fixture precisa estar visível para as conexões HTTP. A trava cobre criação, uso e
// remoção da linha já confirmada, em paralelo com o drill fiscal na mesma base.
export async function withPlatformAdminFixtureLock<T>(admin: AdminClient, run: () => Promise<T>): Promise<T> {
  return admin.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(20260864::bigint)`;
    return run();
  }, TX_OPTIONS);
}

export type SharedGlobalRole = {
  readonly id: string;
  /** `true` quando ESTA chamada criou a linha (ela não existia). */
  readonly created: boolean;
};

/**
 * Devolve o papel GLOBAL da chave, criando-o se faltar — serializado com o provisionamento de RBAC e com as
 * outras suítes, para a linha de sistema ser sempre UMA.
 */
export async function ensureSharedGlobalRole(
  admin: AdminClient,
  input: { readonly key: string; readonly name?: string; readonly scope?: string },
): Promise<SharedGlobalRole> {
  return admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${RBAC_PROVISION_ADVISORY_LOCK}::bigint)`;

    const existing = await tx.role.findFirst({
      where: { tenant_id: null, key: input.key },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
      select: { id: true },
    });

    if (existing) {
      return { id: existing.id, created: false };
    }

    const created = await tx.role.create({
      data: { tenant_id: null, key: input.key, name: input.name ?? `Papel ${input.key}`, scope: input.scope ?? "system" },
      select: { id: true },
    });

    return { id: created.id, created: true };
  }, TX_OPTIONS);
}

/**
 * Teardown dos papéis globais que a suíte criou. Apaga SÓ o que é descartável: linha global, de chave que o
 * provisionamento não usa, e sem ninguém atribuído. Papel de chave provisionada fica (regra 2 acima).
 * Devolve os ids efetivamente apagados.
 */
export async function dropDisposableGlobalRoles(admin: AdminClient, roleIds: readonly string[]): Promise<string[]> {
  if (roleIds.length === 0) {
    return [];
  }

  return admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${RBAC_PROVISION_ADVISORY_LOCK}::bigint)`;

    const deleted = await tx.$queryRaw<Array<{ id: string }>>`
      DELETE FROM roles r
      WHERE r.id = ANY(${[...roleIds]}::uuid[])
        AND r.tenant_id IS NULL
        AND NOT (r.key = ANY(${[...PROVISIONED_GLOBAL_ROLE_KEYS]}::text[]))
        AND NOT EXISTS (SELECT 1 FROM user_role_assignments ura WHERE ura.role_id = r.id)
      RETURNING r.id::text AS id
    `;

    return deleted.map((row) => row.id);
  }, TX_OPTIONS);
}
