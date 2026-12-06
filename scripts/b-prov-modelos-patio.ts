// B-PROV-MODELOS-PATIO — script de backfill para organizações que já existem.
// Espelho de scripts/san3-18-provisionar-modulos.ts.
import "dotenv/config";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  hasYardModule,
  provisionYardChecklistTemplates,
  type YardProvisioner,
} from "../src/modules/checklists/yard-checklist.provisioning.js";
import type { YardProvisioningResult } from "../src/modules/checklists/yard-checklist.provisioning.js";

class SimulacaoDesfeita extends Error {
  constructor(readonly resultado: Omit<ProvisionamentoPatioRelatorio, "linhas" | "codigoDeSaida">) {
    super("simulação desfeita");
  }
}

export type ProvisionamentoPatioOpcoes = {
  readonly aplicar: boolean;
  readonly somenteOrganizacoes?: readonly string[];
  readonly provisionar?: YardProvisioner;
};

export type ProvisionamentoPatioRelatorio = {
  readonly linhas: readonly string[];
  readonly codigoDeSaida: number;
  readonly organizacoes: number;
  readonly com_patio: number;
  readonly a_provisionar: number;
  readonly provisionadas: number;
  readonly modelos_criados: number;
  readonly regras_criadas: number;
  readonly falhas: number;
  readonly incompletas_depois: number;
};

function recusado(): ProvisionamentoPatioRelatorio {
  return {
    linhas: ["recusado=papel_com_bypass"],
    codigoDeSaida: 2,
    organizacoes: 0,
    com_patio: 0,
    a_provisionar: 0,
    provisionadas: 0,
    modelos_criados: 0,
    regras_criadas: 0,
    falhas: 0,
    incompletas_depois: 0,
  };
}

export async function provisionarModelosDePatio(
  client: PrismaClient,
  opcoes: ProvisionamentoPatioOpcoes,
): Promise<ProvisionamentoPatioRelatorio> {
  const provisionar = opcoes.provisionar ?? provisionYardChecklistTemplates;

  // Verificar papel
  const papelRows = await client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
  );
  const papel = papelRows[0];
  if (papel && (papel.rolsuper || papel.rolbypassrls)) return recusado(); // PROV-SEM-BYPASS

  const escopo = opcoes.somenteOrganizacoes ? [...opcoes.somenteOrganizacoes] : undefined;

  // Varredura
  const orgs = await client.$queryRawUnsafe<Array<{ id: string; slug: string; modules: string[] }>>(
    `SELECT id::text AS id, slug, modules FROM tenants${escopo ? " WHERE id = ANY($1::uuid[])" : ""} ORDER BY id`,
    ...(escopo ? [escopo] : []),
  );

  const alvos = orgs.filter((org) => hasYardModule(org.modules) && org.slug !== "platform"); // PROV-ALVO

  let modelosCriados = 0;
  let regrasCriadas = 0;
  let provisionadas = 0;
  let falhas = 0;
  const falhaIds: string[] = [];

  try {
    await client.$transaction(async (tx) => {
      for (const org of alvos) {
        try {
          const resultado = await withTenantRls(
            // withTenantRls takes a PrismaClient; we use a wrapper that delegates to tx
            { $transaction: async <T>(fn: (tx2: Parameters<typeof provisionar>[0]) => Promise<T>) => fn(tx) } as unknown as PrismaClient,
            org.id,
            async (tx2) => provisionar(tx2, { tenantId: org.id, actorUserId: null, trigger: "backfill", publishAuditEvent: false }),
          );
          modelosCriados += resultado.created.length;
          regrasCriadas += resultado.rulesCreated;
          if (resultado.created.length > 0) provisionadas += 1;
        } catch (erro) {
          falhas += 1;
          falhaIds.push(org.id);
        }
      }

      if (!opcoes.aplicar) throw new SimulacaoDesfeita({ ...baseRelatorio() }); // PROV-SIMULA
    });
  } catch (erro) {
    if (erro instanceof SimulacaoDesfeita) {
      // Simulação: resultado acima já contém a contagem real
    } else {
      throw erro;
    }
  }

  // Conferência final (com --aplicar)
  let incompletasDepois = 0;
  if (opcoes.aplicar) {
    for (const org of alvos) {
      const temModelo = await client.$queryRawUnsafe<Array<{ type: string }>>(
        `SELECT DISTINCT schema->>'vehicleInspectionType' AS type FROM checklist_templates WHERE tenant_id = $1::uuid AND schema->>'kind' = 'yard_inspection'`,
        org.id,
      );
      const tiposComModelo = new Set(temModelo.map((r) => r.type));
      const faltando = ["CAR", "MOTORCYCLE", "TRUCK", "TRAILER"].filter((t) => !tiposComModelo.has(t));
      if (faltando.length > 0) incompletasDepois += 1;
    }
  }

  const codigoDeSaida = falhas > 0 || incompletasDepois > 0 ? 1 : 0;
  const linhas = [
    `modo=${opcoes.aplicar ? "aplicar" : "simulacao"}`,
    `organizacoes=${orgs.length}`,
    `com_patio=${alvos.length}`,
    `a_provisionar=${provisionadas}`,
    `provisionadas=${provisionadas}`,
    `modelos_criados=${modelosCriados}`,
    `regras_criadas=${regrasCriadas}`,
    `falhas=${falhas}`,
    `incompletas_depois=${incompletasDepois}`,
  ];
  for (const fid of falhaIds) {
    linhas.push(`falha=${fid}`);
  }
  if (codigoDeSaida !== 0) linhas.push("FALHOU");

  return {
    linhas,
    codigoDeSaida,
    organizacoes: orgs.length,
    com_patio: alvos.length,
    a_provisionar: provisionadas,
    provisionadas,
    modelos_criados: modelosCriados,
    regras_criadas: regrasCriadas,
    falhas,
    incompletas_depois: incompletasDepois,
  };
}

function baseRelatorio(): { modelos_criados: number; regras_criadas: number; provisionadas: number } {
  return { modelos_criados: 0, regras_criadas: 0, provisionadas: 0 };
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL é obrigatório.");
    process.exit(2);
  }
  const aplicar = process.argv.includes("--aplicar");
  const client = createPrismaClient(connectionString);
  try {
    const relatorio = await provisionarModelosDePatio(client, { aplicar });
    console.log(relatorio.linhas.join("\n"));
    process.exitCode = relatorio.codigoDeSaida;
  } finally {
    await client.$disconnect();
  }
}

const chamadoDireto = Boolean(process.argv[1]) && /b-prov-modelos-patio\.ts$/i.test(process.argv[1]);
if (chamadoDireto) {
  main().catch((erro) => {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exit(1);
  });
}