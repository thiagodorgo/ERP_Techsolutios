// B-SUPERVISOR-AUTORIZA-SAIDA — lista SÓ DE LEITURA das autorizações dadas por dentro antes da regra do documento.
// Uso: npx tsx scripts/patio-listar-autorizacoes-sem-documento.ts --organizacao <id da organização>
// Não grava nada: serve para o dono ver, no dia da subida, o que saiu ou vai sair sem documento guardado.
import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import { approvedWithoutDocument } from "../src/modules/release/release-approval.js";

export type ApprovalWithoutDocument = {
  readonly releaseId: string;
  readonly processId: string;
  readonly plate: string | null;
  readonly kind: string;
  readonly status: string;
  readonly approvedAt: Date;
};

export async function listApprovalsWithoutDocument(client: PrismaClient, tenantId: string): Promise<readonly ApprovalWithoutDocument[]> {
  const rows = await withTenantRls(client, tenantId, (tx) =>
    tx.impoundRelease.findMany({
      where: { tenant_id: tenantId, authority_approved_at: { not: null } },
      orderBy: [{ authority_approved_at: "asc" }, { id: "asc" }],
      select: {
        id: true, process_id: true, kind: true, status: true,
        authority_approved_at: true, authority_credential_id: true, authority_document_id: true,
        process: { select: { vehicle_plate: true } },
      },
    }));
  // A mesma régua do selo da tela.
  return rows.flatMap((row) =>
    row.authority_approved_at && approvedWithoutDocument({
      authorityApprovedAt: row.authority_approved_at,
      authorityCredentialId: row.authority_credential_id ?? undefined,
      authorityDocumentId: row.authority_document_id ?? undefined,
    })
      ? [{ releaseId: row.id, processId: row.process_id, plate: row.process.vehicle_plate, kind: row.kind, status: row.status, approvedAt: row.authority_approved_at }]
      : []);
}

async function main(): Promise<number> {
  const index = process.argv.indexOf("--organizacao");
  const tenantId = index < 0 ? undefined : process.argv[index + 1];
  if (!tenantId) {
    console.error("informe --organizacao <id da organização>");
    return 2;
  }
  const { prisma } = await import("../src/database/prisma.js");
  try {
    const rows = await listApprovalsWithoutDocument(prisma, tenantId);
    console.log(`organização: ${tenantId}`);
    console.log("autorizadas sem documento, antes da regra:");
    for (const row of rows) {
      const kind = row.kind === "FOR_REPAIR" ? "reparo" : "liberação";
      console.log(`- processo ${row.processId} placa ${row.plate ?? "sem placa"} ${kind} situação ${row.status} autorizada em ${row.approvedAt.toISOString()}`);
    }
    console.log(`total: ${rows.length}`);
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/patio-listar-autorizacoes-sem-documento.ts")) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
