import "dotenv/config";

import { prisma } from "../src/database/prisma.js";
import {
  reconcileDefaultCostCenters,
  type DefaultCostCenterTenantPage,
} from "../src/modules/registry/financial-classifications/financial-classifications.service.js";

// Catch-up idempotente do B-LEG-M04-01. Executar após `prisma migrate deploy` e antes de publicar
// a nova versão. Repetir é seguro; `--after=<tenant-id>` permite retomar uma varredura interrompida.
// Nunca promove cadastro pelo nome: a identidade do padrão é `system_key`.

const afterTenantId = readStringArg("--after=");
const pageSize = readIntegerArg("--page-size=", 100);

const result = await reconcileDefaultCostCenters(
  {
    async listTenantIds(input): Promise<DefaultCostCenterTenantPage> {
      const rows = await prisma.tenant.findMany({
        where: input.afterTenantId ? { id: { gt: input.afterTenantId } } : undefined,
        orderBy: { id: "asc" },
        take: input.limit + 1,
        select: { id: true },
      });
      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page.at(-1)?.id;
      return {
        tenantIds: page.map((row) => row.id),
        ...(hasMore && last ? { nextCursor: last } : {}),
      };
    },
  },
  { afterTenantId, pageSize },
);

process.stdout.write(`${JSON.stringify(result)}\n`);
await prisma.$disconnect();
if (result.failed > 0) process.exitCode = 1;

function readStringArg(prefix: string): string | undefined {
  const value = process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length).trim();
  return value || undefined;
}

function readIntegerArg(prefix: string, fallback: number): number {
  const value = readStringArg(prefix);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new Error(`${prefix} expects an integer`);
  return parsed;
}
