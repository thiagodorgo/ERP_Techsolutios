import type { Prisma } from "@prisma/client";

// Dados obrigatórios do papel nas fixtures que já exercitam a retirada pela aplicação.
export async function seedAuctionReleaseTermData(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  actorId: string,
): Promise<void> {
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { legal_party_id: true } });
  if (!tenant.legal_party_id) {
    const issuer = await tx.party.create({
      data: { tenant_id: tenantId, kind: "COMPANY", display_name: "Matriz Teste", document_type: "CNPJ", document_key: "11222333000181" },
    });
    await tx.tenant.update({ where: { id: tenantId }, data: { legal_party_id: issuer.id } });
  }
  const process = await tx.impoundProcess.update({
    where: { tenant_id_id: { tenant_id: tenantId, id: processId } },
    data: { vehicle_brand: "Marca Teste", vehicle_model: "Modelo Teste" },
    select: { yard_id: true },
  });
  if (process.yard_id === null) throw new Error("A fixture de retirada exige pátio.");
  await tx.yard.update({
    where: { tenant_id_id: { tenant_id: tenantId, id: process.yard_id } },
    data: { street: "Rua Teste", address_city: "Cidade Teste", address_state: "PR" },
  });
  const edict = await tx.auctionEdict.findFirst({
    where: { tenant_id: tenantId, process_id: processId, round_number: 1 },
    select: { id: true, official_auctioneer_assignments: { select: { id: true } } },
  });
  if (edict?.official_auctioneer_assignments.length) return;
  const edictId = edict?.id ?? (await tx.auctionEdict.create({
    data: { tenant_id: tenantId, process_id: processId, round_number: 1 },
    select: { id: true },
  })).id;
  const auctioneer = await tx.officialAuctioneer.create({
    data: { tenant_id: tenantId, name: "Leiloeiro Teste", created_by: actorId, updated_by: actorId },
    select: { id: true },
  });
  await tx.auctionEdictOfficialAuctioneer.create({
    data: { tenant_id: tenantId, auction_edict_id: edictId, official_auctioneer_id: auctioneer.id, created_by: actorId },
  });
}
