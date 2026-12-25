import type { PrismaClient } from "@prisma/client";

import type { ExitAuthorization } from "../../src/modules/impound/impound.types.js";
import { attachReleaseDocument } from "./release-approval-document.js";

/**
 * Arranjo de toda suíte que tira o veículo por "Outro destino": guarda o documento desta passagem e devolve os campos do
 * pedido. O padrão é a ordem escrita, que serve ao veículo quitado e ao que deve; o furto pede o boletim.
 */
export async function authorizedExit(
  actor: { readonly tenantId: string },
  processId: string,
  client?: Pick<PrismaClient, "attachment">,
  kind: "WRITTEN_ORDER" | "POLICE_REPORT" = "WRITTEN_ORDER",
): Promise<{
  readonly document_id: string;
  readonly document_kind: string;
  readonly authority_reference: string;
  readonly issuer_name?: string;
  readonly issuer_body: string;
}> {
  const { document_id } = await attachReleaseDocument(actor, processId, client);
  return kind === "POLICE_REPORT"
    ? { document_id, document_kind: kind, authority_reference: "BOLETIM-1/2026", issuer_body: "Delegacia de teste" }
    : { document_id, document_kind: kind, authority_reference: "ORDEM-1/2026", issuer_name: "Quem mandou", issuer_body: "Órgão de teste" };
}

/** O mesmo arranjo para quem chama o repositório direto. */
export async function exitAuthorization(
  actor: { readonly tenantId: string },
  processId: string,
  client?: Pick<PrismaClient, "attachment">,
): Promise<ExitAuthorization> {
  const body = await authorizedExit(actor, processId, client);
  return { documentId: body.document_id, kind: "WRITTEN_ORDER", reference: body.authority_reference, issuerName: body.issuer_name, issuerBody: body.issuer_body };
}

/**
 * B-SAIDA-JUDICIAL-MANDADO — o mandado guardado desta passagem para a saída judicial. Devolve o campo do pedido
 * (`document_id`); todo teste que registra saída por ordem judicial passa por aqui.
 */
export async function judicialMandado(
  actor: { readonly tenantId: string },
  processId: string,
  client?: Pick<PrismaClient, "attachment">,
): Promise<{ readonly document_id: string }> {
  return attachReleaseDocument(actor, processId, client, "mandado");
}
