import { Prisma, type PrismaClient } from "@prisma/client";
import { pathToFileURL } from "node:url";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";

// Uso: node --import tsx scripts/leilao-pausas-antigas.ts --tenant <uuid> [--aplicar]
export async function runPauses(client: PrismaClient, args: readonly string[]) {
  const [option, tenantId, flag] = args;
  const apply = flag === "--aplicar";
  if (option !== "--tenant" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(tenantId ?? "")
      || args.length !== (apply ? 3 : 2)) {
    throw new Error("Uso: --tenant <uuid> [--aplicar]");
  }
  return withTenantRls(client, tenantId, async (tx) => {
    const filter = Prisma.sql`WHERE tenant_id = ${tenantId}::uuid AND ended_at IS NULL AND reason = 'AUCTION'`;
    if (!apply) {
      const pauses = await tx.$queryRaw<Array<{ id: string; started_at: Date }>>(
        Prisma.sql`SELECT id, started_at FROM impound_daily_suspensions ${filter} ORDER BY started_at, id`,
      );
      return { mode: "listar", count: pauses.length, pauses };
    }
    // Duração zero preserva o registro e devolve todo o intervalo à cobrança.
    const count = await tx.$executeRaw(
      Prisma.sql`UPDATE impound_daily_suspensions SET ended_at = started_at ${filter}`,
    );
    return { mode: "aplicar", count };
  });
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL ausente.");
  const client = createPrismaClient(process.env.DATABASE_URL);
  try {
    console.log(JSON.stringify(await runPauses(client, process.argv.slice(2))));
  } finally {
    await client.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("Falha ao processar pausas. Confira --tenant <uuid> [--aplicar] e a conexão.");
    process.exitCode = 1;
  });
}
