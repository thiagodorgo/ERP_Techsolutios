import type { PrismaClient } from "@prisma/client";

import type { GeographicKind } from "./geographic-code.types.js";
import { GeographicCodeError } from "./geographic-code.types.js";

// B-LEG-M12-01b-G0 (EMENDA E-GLOBAL.2 item 3) — o ÚNICO escritor do catálogo geográfico GLOBAL (tenant_id NULL).
// Roda numa transação SEM GUC de organização (a política de INSERT endurecida em
// `20261220120000_geographic_codes_global_insert_platform_only` só aceita global nessa condição) e:
//   - recusa rodar dentro do contexto de uma organização (1ª instrução da transação lê o GUC);
//   - recusa linha com organização ou marcada como atendida (global nunca é "atendido");
//   - só INSERE (`ON CONFLICT … DO NOTHING`); nunca atualiza global. Versão nova do IBGE = linha nova com outro
//     `version`;
//   - relê cada linha e falha fechado na divergência de nome/UF: a carga inteira volta.
// Vale na fronteira de confiança do app (errata R1 da crit5m1201): o RLS do projeto confia no GUC que o app define.
// Chamadores: `RlsPrismaGeographicCodeRepository.createBatch` (importador da plataforma, já com o portão
// `assertPlatformCatalogWriter`) e o script de operador `scripts/geographic-catalog-load.ts`. Sem rota HTTP.

export type GlobalGeographicCodeRow = {
  readonly kind: GeographicKind;
  readonly code: string;
  readonly name: string;
  readonly uf?: string;
  readonly version: string;
  readonly isAttended?: boolean;
  readonly tenantId?: string | null;
};

// A carga do IBGE inteiro (~5,6 mil linhas, duas instruções cada) não cabe no teto padrão de 5 s da transação
// interativa do Prisma.
const PLATFORM_LOAD_TIMEOUT_MS = 600_000;

export async function ensureGlobalGeographicCatalog(
  client: PrismaClient,
  rows: readonly GlobalGeographicCodeRow[],
): Promise<{ inserted: number; unchanged: number }> {
  if (rows.some((row) => (row.tenantId !== undefined && row.tenantId !== null) || row.isAttended === true)) {
    throw new GeographicCodeError(
      400,
      "GEO_PLATFORM_WRITER",
      "geographic_platform_writer_tenant_row",
      "The global geographic catalog writer only accepts rows without organization and not attended.",
    );
  }
  return client.$transaction(
    async (tx) => {
      const [context] = await tx.$queryRaw<Array<{ tenant: string | null }>>`
        SELECT current_setting('app.current_tenant_id', true) AS tenant`;
      if (context?.tenant !== null && context?.tenant !== undefined && context.tenant !== "") {
        throw new GeographicCodeError(
          500,
          "GEO_PLATFORM_WRITER",
          "geographic_platform_writer_in_tenant_context",
          "The global geographic catalog writer cannot run inside an organization context.",
        );
      }
      let inserted = 0;
      let unchanged = 0;
      for (const row of rows) {
        const uf = row.uf ?? null;
        const created = await tx.$executeRaw`
          INSERT INTO geographic_codes (tenant_id, kind, code, name, uf, version, is_attended)
          VALUES (NULL, ${row.kind}, ${row.code}, ${row.name}, ${uf}, ${row.version}, false)
          ON CONFLICT (kind, code, version) WHERE tenant_id IS NULL DO NOTHING`;
        const [stored] = await tx.$queryRaw<Array<{ name: string; uf: string | null; is_attended: boolean }>>`
          SELECT name, uf, is_attended FROM geographic_codes
           WHERE tenant_id IS NULL AND kind = ${row.kind} AND code = ${row.code} AND version = ${row.version}`;
        if (!stored || stored.name !== row.name || stored.uf !== uf || stored.is_attended !== false) {
          throw new GeographicCodeError(
            409,
            "GEO_CONFLICT",
            "geographic_global_catalog_divergent",
            "The global geographic catalog already has this kind/code/version with a different name or UF.",
          );
        }
        if (created > 0) inserted += 1;
        else unchanged += 1;
      }
      return { inserted, unchanged };
    },
    { timeout: PLATFORM_LOAD_TIMEOUT_MS },
  );
}
