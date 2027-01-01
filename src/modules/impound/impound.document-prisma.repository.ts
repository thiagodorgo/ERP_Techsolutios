import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

import { findActiveSoldRound } from "../auction/auction.repository.js";
import type { AuctionAttempt, AuctionOutcome } from "../auction/auction.types.js";
import { withTenantRls } from "../../database/rls.js";
import { PrismaAttachmentRepository } from "../attachments/attachment-prisma.repository.js";
import { EXIT_DOCUMENT_LOGO_RETENTION } from "../attachments/attachment.repository.js";
import { PrismaBranchRepository } from "../branches/branch-prisma.repository.js";
import { LEGACY_PRESENTATION_ORIGIN_LABEL } from "./impound.presentation.types.js";
import { PrismaPresentationRepository } from "./impound.presentation-prisma.repository.js";
import { toPresentationActs } from "./impound.presentation.dto.js";
import { entryCorrectedNotice } from "./impound-billing-entry.js";
import { snapshotExitInspection, type ImpoundDocumentRepository } from "./impound.document.repository.js";
import { buildAuctionCommitmentSnapshot, buildAuctionReleaseSnapshot, jsonStr, readAuctionReleaseAuthorization } from "./impound.document-auction-term.js";
import { AUCTION_RELEASE_TERM_TITLE, ImpoundDocumentError, assertSafeDocumentPayload } from "./impound.document.types.js";
import type {
  AuctionCommitmentIssuance,
  AuctionDocumentSubject,
  AuctionReleaseAct,
  AuctionTermIssuerDayData,
  CreateDocumentActAuditInput,
  CreateDocumentPrintInput,
  CreateImpoundDocumentInput,
  CreateImpoundDocumentVersionInput,
  CreatePersonalDataAccessLogInput,
  DocumentPayload,
  DocumentVersionsPage,
  ImpoundDocumentTransaction,
  ImpoundDocumentProcessScope,
  ImpoundDocumentType,
  ImpoundProcessDocument,
  JudicialReleaseDocumentSubject,
  ProcessDocumentPrintRecord,
  ReleaseDocumentSubject,
  RepairPresentationDocumentSubject,
} from "./impound.document.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaImpoundDocumentRepository implements ImpoundDocumentRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    const process = await this.client.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: processId }, select: { id: true } });
    return process !== null;
  }

  async findProcessScope(tenantId: string, processId: string): Promise<ImpoundDocumentProcessScope | undefined> {
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: tenantId, id: processId },
      select: { id: true, yard_id: true, profile_id: true },
    });
    if (!process) return undefined;
    return {
      id: process.id,
      yardId: process.yard_id,
      authorityId: process.profile_id,
    };
  }

  async findCompletedReleaseSubject(tenantId: string, processId: string, releasedAt?: Date): Promise<ReleaseDocumentSubject | undefined> {
    const releases = await this.client.impoundRelease.findMany({
      where: {
        tenant_id: tenantId,
        process_id: processId,
        status: "COMPLETED",
        recipient_name: { not: null },
        released_at: releasedAt === undefined
          ? { not: null }
          : { gte: releasedAt, lt: new Date(releasedAt.getTime() + 1) },
        settled_total: { not: null },
      },
      orderBy: { released_at: "desc" },
      take: releasedAt === undefined ? 1 : 2,
      select: { recipient_name: true, released_at: true, settled_total: true, recipient_party_id: true },
    });
    const release = releases.length === 1 ? releases[0] : undefined;
    if (!release || release.recipient_name === null || release.released_at === null || release.settled_total === null) {
      return undefined;
    }
    return {
      recipientName: release.recipient_name,
      releasedAt: release.released_at,
      settledTotal: release.settled_total.toFixed(2),
      ...(release.recipient_party_id !== null ? { recipientPartyId: release.recipient_party_id } : {}),
    };
  }

  async findEffectiveSaleSubject(tenantId: string, processId: string): Promise<AuctionDocumentSubject | undefined> {
    const rows = await this.client.auctionAttempt.findMany({
      where: { tenant_id: tenantId, process_id: processId, outcome: { in: ["SOLD", "NO_PAYMENT"] } },
      select: {
        round_number: true,
        outcome: true,
        defaulted_sale_round: true,
        winner_ref: true,
        sold_amount: true,
        sale_note_reference: true,
      },
    });
    const activeRound = findActiveSoldRound(
      rows.map((row) => ({
        roundNumber: row.round_number,
        outcome: row.outcome as AuctionOutcome,
        defaultedSaleRound: row.defaulted_sale_round ?? undefined,
      })) as unknown as AuctionAttempt[],
    );
    if (activeRound === undefined) return undefined;
    const sold = rows.find((row) => row.outcome === "SOLD" && row.round_number === activeRound);
    if (!sold || sold.winner_ref === null || sold.sold_amount === null) return undefined;
    return {
      winnerRef: sold.winner_ref,
      soldAmount: sold.sold_amount.toFixed(2),
      roundNumber: sold.round_number,
      ...(sold.sale_note_reference !== null ? { saleNoteReference: sold.sale_note_reference } : {}),
    };
  }

  async findRepairPresentationSubject(tenantId: string, processId: string, presentationId?: string): Promise<RepairPresentationDocumentSubject | undefined> {
    const row = await this.client.impoundPresentation.findFirst({
      where: {
        tenant_id: tenantId,
        process_id: processId,
        voided_at: null,
        ...(presentationId !== undefined ? { id: presentationId } : {}),
      },
      orderBy: { created_at: "desc" },
      select: {
        id: true, version: true, due_at: true, presented_at: true, origin: true,
        process: { select: { yard_id: true, vehicle_plate: true, vehicle_brand: true, vehicle_model: true, vehicle_color: true } },
        legacy_notice_version_id: true, legacy_closure_version_id: true,
      },
    });
    if (!row) return undefined;
    const evidence = row.legacy_notice_version_id || row.legacy_closure_version_id
      ? await new PrismaPresentationRepository(this.client).history(tenantId, processId, row.id)
      : undefined;
    const historicalActs = evidence && toPresentationActs(evidence)
      .flatMap(({ kind, occurredAt, originLabel }) =>
        originLabel === undefined ? [] : [{ kind, occurredAt, originLabel }]);
    const presentedAt = evidence?.legacyClosure?.kind === "PRESENTED"
      ? evidence.legacyClosure.occurredAt
      : row.presented_at;
    const process = row.process;
    let printSnapshot: RepairPresentationDocumentSubject["printSnapshot"];
    if (presentationId === undefined && process) {
      const [version, issuer] = await Promise.all([
        this.client.impoundPresentationVersion.findFirst({
          where: { tenant_id: tenantId, process_id: processId, presentation_id: row.id, version: row.version },
          select: { snapshot: true },
        }),
        this.findRepairTermIssuer(tenantId, process.yard_id),
      ]);
      const snapshot = version?.snapshot;
      const fields: Record<string, unknown> = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : {};
      // A versão da obrigação prevalece sobre o processo, inclusive quando a correção apagou um campo.
      const read = (key: string, fallback: string | null) => Object.hasOwn(fields, key) ? jsonStr(fields[key]) : fallback;
      printSnapshot = {
        vehicle: {
          plate: read("vehiclePlate", process.vehicle_plate), brand: read("vehicleBrand", process.vehicle_brand),
          model: read("vehicleModel", process.vehicle_model), color: read("vehicleColor", process.vehicle_color),
        },
        issuer,
        originLabel: row.origin === "LEGACY_IMPORT" ? LEGACY_PRESENTATION_ORIGIN_LABEL : historicalActs?.[0]?.originLabel ?? null,
      };
    }
    return {
      id: row.id, version: row.version, dueAt: row.due_at,
      presentedAt: presentedAt === null ? undefined : new Date(presentedAt),
      historicalActs,
      printSnapshot,
    };
  }

  private async findRepairTermIssuer(tenantId: string, yardId: string | null) {
    const branches = new PrismaBranchRepository(this.client);
    const branchId = yardId ? await branches.findYardBranchId(tenantId, yardId) : undefined;
    const branch = branchId ? await branches.findById(tenantId, branchId) : undefined;
    return branch ? {
      displayName: branch.tradeName?.trim() || branch.name,
      cnpj: branch.cnpj,
      phone: branch.phone,
      address: {
        postalCode: branch.postalCode, street: branch.street, number: branch.number,
        district: branch.district, city: branch.city, state: branch.state,
      },
    } : null;
  }

  // B-LEG-M01-01b — subject judicial derivado do ato persistido (ProcessExit kind=JUDICIAL, 1 por processo) +
  // processo (veículo/entrada/pátio). A identificação funcional do oficial vive em destination_ref (opaca).
  async findJudicialReleaseSubject(tenantId: string, processId: string): Promise<JudicialReleaseDocumentSubject | undefined> {
    const exit = await this.client.processExit.findFirst({
      where: { tenant_id: tenantId, process_id: processId, kind: "JUDICIAL" },
      select: {
        exit_at: true, court_case_number: true, court_name: true, officer_name: true,
        order_reference: true, destination_ref: true, debt_open_amount: true,
      },
    });
    if (!exit || exit.court_case_number === null || exit.court_name === null || exit.officer_name === null || exit.order_reference === null || exit.debt_open_amount === null) {
      return undefined;
    }
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: tenantId, id: processId },
      select: { vehicle_plate: true, vehicle_brand: true, vehicle_model: true, entered_at: true, billing_entry_locked_at: true, billing_entered_at: true, yard_id: true },
    });
    const yard = process?.yard_id
      ? await this.client.yard.findFirst({ where: { tenant_id: tenantId, id: process.yard_id }, select: { name: true, timezone: true } })
      : null;
    return {
      yardName: yard?.name ?? undefined,
      timeZone: yard?.timezone ?? undefined,
      vehiclePlate: process?.vehicle_plate ?? undefined,
      vehicleBrand: process?.vehicle_brand ?? undefined,
      vehicleModel: process?.vehicle_model ?? undefined,
      enteredAt: process?.entered_at ?? undefined,
      entryNotice: entryCorrectedNotice({
        enteredAt: process?.entered_at ?? undefined,
        billingEntryLockedAt: process?.billing_entry_locked_at ?? undefined,
        billingEnteredAt: process?.billing_entered_at ?? undefined,
      }),
      exitAt: exit.exit_at,
      courtCaseNumber: exit.court_case_number,
      courtName: exit.court_name,
      officerName: exit.officer_name,
      officerFunctionalId: exit.destination_ref ?? undefined,
      orderReference: exit.order_reference,
      debtOpenAmount: exit.debt_open_amount.toFixed(2),
    };
  }

  async listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]> {
    const rows = await this.client.impoundProcessDocument.findMany({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: [{ document_type: "asc" }, { version: "desc" }],
    });
    return rows.map(mapDocument);
  }

  async findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined> {
    const row = await this.client.impoundProcessDocument.findFirst({
      where: { tenant_id: tenantId, process_id: processId, document_id: documentId },
      orderBy: { version: "desc" },
    });
    return row ? mapDocument(row) : undefined;
  }

  // B-LEG-M06-06 (06b) — a versão exata, com a organização primeiro; versão que não existe é ausência, nunca a última.
  async findByDocumentIdAndVersion(tenantId: string, processId: string, documentId: string, version: number): Promise<ImpoundProcessDocument | undefined> {
    const row = await this.client.impoundProcessDocument.findFirst({
      where: { tenant_id: tenantId, process_id: processId, document_id: documentId, version },
    });
    return row ? mapDocument(row) : undefined;
  }

  async listVersionsByDocumentId(tenantId: string, processId: string, documentId: string, page?: DocumentVersionsPage): Promise<readonly ImpoundProcessDocument[]> {
    const rows = await this.client.impoundProcessDocument.findMany({
      where: {
        tenant_id: tenantId,
        process_id: processId,
        document_id: documentId,
        ...(page?.beforeVersion !== undefined ? { version: { lt: page.beforeVersion } } : {}),
      },
      orderBy: { version: "desc" },
      ...(page ? { take: page.limit } : {}),
    });
    return rows.map(mapDocument);
  }

  async createDocument(input: CreateImpoundDocumentInput, issuedAt = new Date()): Promise<ImpoundProcessDocument> {
    const created = await this.client.impoundProcessDocument.create({
      data: {
        tenant_id: input.tenantId,
        document_id: randomUUID(),
        process_id: input.processId,
        document_type: input.documentType,
        title: input.title,
        version: 1,
        reason: null,
        payload: input.payload as Prisma.InputJsonValue,
        issued_by: input.issuedBy ?? null,
        issued_at: issuedAt,
      },
    });
    return mapDocument(created);
  }

  async createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument> {
    const created = await this.client.impoundProcessDocument.create({
      data: {
        tenant_id: input.tenantId,
        document_id: input.documentId,
        process_id: input.processId,
        document_type: input.documentType,
        title: input.title,
        version: nextVersion,
        reason: input.reason,
        payload: input.payload as Prisma.InputJsonValue,
        issued_by: input.issuedBy ?? null,
        issued_at: new Date(),
      },
    });
    return mapDocument(created);
  }

  async createPrint(input: CreateDocumentPrintInput): Promise<ProcessDocumentPrintRecord> {
    const created = await this.client.processDocumentPrint.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        document_type: input.documentType,
        party_id: input.partyId,
        party_role: input.partyRole,
        party_role_id: input.partyRoleId,
        with_personal_data: input.withPersonalData,
        printed_by: input.printedBy,
        printed_at: new Date(),
        versioned_document_id: input.versionedDocumentId,
      },
    });
    return mapPrint(created);
  }

  async createPersonalDataAccessLog(input: CreatePersonalDataAccessLogInput): Promise<void> {
    await this.client.partyDataAccessLog.create({
      data: {
        tenant_id: input.tenantId,
        party_id: input.partyId,
        actor_id: input.actorId,
        field_class: input.fieldClass,
        purpose: input.purpose,
        accessed_at: new Date(),
      },
    });
  }

  // B-LEG-M06-06 — arrematante da autorização de retirada da MESMA rodada do retrato (fonte (a) da trilha):
  // a autorização mais recente da rodada (cadeia de substituição). O vínculo é SÓ pelo winner_party_id
  // persistido no ato — nunca por semelhança de nome com o winner_ref textual.
  async findCommitmentWinnerParty(tenantId: string, processId: string, soldRound: number): Promise<string | undefined> {
    const row = await this.client.auctionPickupAuthorization.findFirst({
      where: { tenant_id: tenantId, process_id: processId, sold_round: soldRound },
      orderBy: { authorized_at: "desc" },
      select: { winner_party_id: true },
    });
    return row?.winner_party_id;
  }

  // B-LEG-M06-06 (06b · retrato) — o ato de entrega ao arrematante (retirada física, fatia 05): uma por
  // processo, presa à autorização vigente e à rodada SOLD efetiva. Sem o ato, o termo de liberação não nasce.
  async findAuctionReleaseAct(tenantId: string, processId: string): Promise<AuctionReleaseAct | undefined> {
    const pickup = await this.client.auctionPickup.findFirst({
      where: { tenant_id: tenantId, process_id: processId },
      select: { id: true, authorization_id: true, picked_up_by_party_id: true, picked_up_at: true },
    });
    if (!pickup) return undefined;
    const authorization = await this.client.auctionPickupAuthorization.findFirst({
      where: { tenant_id: tenantId, process_id: processId, id: pickup.authorization_id },
      select: { sold_round: true },
    });
    if (!authorization) return undefined;
    return {
      pickupId: pickup.id,
      authorizationId: pickup.authorization_id,
      collectorPartyId: pickup.picked_up_by_party_id,
      roundNumber: authorization.sold_round,
      pickedUpAt: pickup.picked_up_at,
    };
  }

  // B-LEG-M06-06 (06b · retrato) — os dados do DIA montados das tabelas, dentro da transação de emissão (mesmo
  // lock/RLS). Dado obrigatório do molde ausente → o builder puro recusa com a lista (409), nunca branco. O
  // timbre segue o envelope dos termos de saída (process-document.service readPrintEnvelope): razão social e
  // CNPJ da pessoa jurídica da organização (matriz, decisão do dono decisoes-dono.md:594-597), endereço/telefone/
  // e-mail/logo da filial do pátio (ausente → o próprio pátio), fuso do PÁTIO (Yard.timezone — a data/hora do
  // papel são as do lugar do ato; o motor de diárias lê do mesmo campo).
  private async readAuctionTermDayContext(tenantId: string, processId: string) {
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: tenantId, id: processId },
      select: {
        vehicle_plate: true, vehicle_brand: true, vehicle_model: true, vehicle_color: true,
        vehicle_chassis: true, vehicle_renavam: true, entered_at: true, removal_document_number: true,
        vehicle_type_id: true, owner_name: true, yard_id: true, uop_id: true, authority_unit: { select: { name: true } },
      },
    });
    if (!process) {
      throw new ImpoundDocumentError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const yard = process.yard_id
      ? await this.client.yard.findFirst({
          where: { tenant_id: tenantId, id: process.yard_id },
          select: { branch_id: true, timezone: true, street: true, address_number: true, address_complement: true, address_neighborhood: true, address_city: true, address_state: true },
        })
      : null;
    const issuer = await this.resolveAuctionTermIssuer(tenantId, yard);
    return { process, yard, issuer };
  }

  async resolveAuctionTermSnapshot(tenantId: string, processId: string, issuedAt: Date): Promise<DocumentPayload> {
    return (await this.resolveAuctionCommitmentIssuance(tenantId, processId, issuedAt)).snapshot;
  }

  // B-LEG-M06-06 (G4 · dinheiro) — leitura ÚNICA do retrato do compromisso dentro da transação que grava o
  // documento: primeiro a trava do processo (FOR UPDATE, a MESMA que os atos de venda/retirada usam — o
  // recordAttemptAtomic só muda a venda sob ela), depois rodada, arrematante, valor E assinante da mesma
  // rodada saem de uma só leitura consistente. Nunca duas leituras separadas da venda: papel que mistura
  // rodada/valor de uma com assinante de outra é dinheiro errado (achado G4 da junta).
  async resolveAuctionCommitmentIssuance(tenantId: string, processId: string, issuedAt: Date): Promise<AuctionCommitmentIssuance> {
    await this.client.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT id FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
      tenantId, processId,
    );
    const { process, yard, issuer } = await this.readAuctionTermDayContext(tenantId, processId);
    const sale = await this.findEffectiveSaleSubject(tenantId, processId);
    if (!sale) {
      throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "auction_not_sold", "Auction commitment term requires an effective sold round for this custody process.");
    }
    const signer = await this.resolveCommitmentSigner(tenantId, processId, sale.roundNumber);
    const snapshot = buildAuctionCommitmentSnapshot({
      issuer,
      byProxy: false,
      signer,
      vehicle: { brand: process.vehicle_brand, model: process.vehicle_model, plate: process.vehicle_plate },
      yard: { city: yard?.address_city ?? null, state: yard?.address_state ?? null },
    }, issuedAt);
    return { sale, snapshot };
  }

  // O chamador já gravou a retirada e mantém o lock do processo na transação.
  async createAuctionReleaseTermAtPickup(tenantId: string, processId: string, actorId: string, act: AuctionReleaseAct): Promise<void> {
    const snapshot = await this.buildReleaseSnapshotAtPickup(tenantId, processId, act);
    const document = await this.createDocument({
      tenantId,
      processId,
      documentType: "AUCTION_RELEASE_TERM",
      title: AUCTION_RELEASE_TERM_TITLE,
      payload: assertSafeDocumentPayload({
        roundNumber: act.roundNumber,
        sourceAct: { kind: "AUCTION_PICKUP", id: act.pickupId },
        snapshot,
      }),
      issuedBy: actorId,
    }, act.pickedUpAt);
    await this.createActAuditLog({
      tenantId,
      actorUserId: actorId,
      action: "impound.document.auction_release_term.created",
      entity: "impound_process_document",
      entityId: document.documentId,
      metadata: { processId, pickupId: act.pickupId },
    });
  }

  private async buildReleaseSnapshotAtPickup(tenantId: string, processId: string, act: AuctionReleaseAct): Promise<DocumentPayload> {
    const { process, yard, issuer } = await this.readAuctionTermDayContext(tenantId, processId);
    const authorization = await this.client.auctionPickupAuthorization.findFirst({
      where: { tenant_id: tenantId, process_id: processId, id: act.authorizationId },
      select: { transport_snapshot: true, party_snapshot: true },
    });
    // O retirante e o transporte saem do retrato CONGELADO da autorização (o papel reimprime o ato, T-B02).
    const [vehicleType, uop, auctioneerName, ownerDocument] = await Promise.all([
      process.vehicle_type_id ? this.client.vehicleType.findFirst({ where: { tenant_id: tenantId, id: process.vehicle_type_id }, select: { name: true } }) : null,
      process.uop_id ? this.client.branch.findFirst({ where: { tenant_id: tenantId, id: process.uop_id }, select: { name: true } }) : null,
      this.resolveAuctioneerName(tenantId, processId, act.roundNumber),
      this.resolveOwnerDocument(tenantId, processId, process.owner_name),
    ]);
    return buildAuctionReleaseSnapshot({
      issuer,
      auctioneerName,
      ...readAuctionReleaseAuthorization(authorization?.party_snapshot, authorization?.transport_snapshot),
      vehicle: {
        enteredAt: process.entered_at,
        origin: process.authority_unit?.name ?? uop?.name ?? null,
        drv: process.removal_document_number,
        type: vehicleType?.name ?? null,
        plate: process.vehicle_plate,
        brand: process.vehicle_brand,
        model: process.vehicle_model,
        color: process.vehicle_color,
        chassis: process.vehicle_chassis,
        renavam: process.vehicle_renavam,
        ownerName: process.owner_name,
        ownerDocument,
      },
      yard: {
        street: yard?.street ?? null,
        number: yard?.address_number ?? null,
        complement: yard?.address_complement ?? null,
        district: yard?.address_neighborhood ?? null,
        city: yard?.address_city ?? null,
        state: yard?.address_state ?? null,
      },
    }, act.pickedUpAt);
  }

  private async resolveAuctionTermIssuer(
    tenantId: string,
    yard: { branch_id: string | null; timezone: string; street: string | null; address_number: string | null; address_neighborhood: string | null; address_city: string | null; address_state: string | null } | null,
  ): Promise<AuctionTermIssuerDayData> {
    const tenant = await this.client.tenant.findFirst({
      where: { id: tenantId },
      select: { legal_party: { select: { display_name: true, document_key: true } } },
    });
    const branch = yard?.branch_id
      ? await this.client.branch.findFirst({
          where: { tenant_id: tenantId, id: yard.branch_id },
          select: { id: true, street: true, number: true, district: true, city: true, state: true, phone: true, company_email: true, logo_attachment_id: true },
        })
      : null;
    const address = branch
      ? joinTermAddress(branch.street, branch.number, branch.district, branch.city, branch.state)
      : yard
        ? joinTermAddress(yard.street, yard.address_number, yard.address_neighborhood, yard.address_city, yard.address_state)
        : null;
    return {
      legalName: tenant?.legal_party?.display_name ?? null,
      matrixDocument: tenant?.legal_party?.document_key ?? null,
      address,
      phone: branch?.phone ?? null,
      email: branch?.company_email ?? null,
      logo: branch?.logo_attachment_id ? { branchId: branch.id, attachmentId: branch.logo_attachment_id } : null,
      // O fuso do PAPEL é o do pátio (frontend auction-document.types.ts: "Fuso do pátio: a data e a hora do
      // papel são as do lugar do ato"); Yard.timezone é a fonte (o motor de diárias lê do mesmo lugar).
      timeZone: yard?.timezone ?? null,
    };
  }

  // Assinante do compromisso: arrematante da mesma rodada, com o contato vigente no dia da emissão.
  private async resolveCommitmentSigner(tenantId: string, processId: string, roundNumber: number) {
    const winnerPartyId = await this.findCommitmentWinnerParty(tenantId, processId, roundNumber);
    const sold = winnerPartyId ? undefined : await this.client.auctionAttempt.findFirst({
      where: { tenant_id: tenantId, process_id: processId, outcome: "SOLD", round_number: roundNumber },
      select: { sale_winner: { select: { name: true, document_type: true, document_number: true } } },
    });
    const soldWinner = sold?.sale_winner;
    const documentType = soldWinner?.document_type;
    // O compromisso pode anteceder a autorização. Nesse caso, só um documento nacional da venda
    // identifica o cadastro para o endereço; a identificação estrangeira exigiria também o país.
    const identity = winnerPartyId ? { id: winnerPartyId }
      : soldWinner && (documentType === "CPF" || documentType === "CNPJ")
        ? { document_type: documentType, document_key: soldWinner.document_number.replace(/\D/g, ""), canonical_party_id: null, identity_confidence: "CONFIRMED" }
        : undefined;
    if (identity) {
      const party = await this.client.party.findFirst({
        where: { tenant_id: tenantId, ...identity },
        select: {
          display_name: true, document_key: true,
          contacts: { where: { is_current: true }, select: { street: true, number: true, complement: true, neighborhood: true, city: true, state: true } },
        },
      });
      if (party) {
        const address = party.contacts.find((contact) => contact.street !== null && contact.city !== null);
        return {
          name: party.display_name,
          document: party.document_key,
          street: address?.street ?? null,
          number: address?.number ?? null,
          complement: address?.complement ?? null,
          district: address?.neighborhood ?? null,
          city: address?.city ?? null,
          state: address?.state ?? null,
        };
      }
    }
    return {
      name: soldWinner?.name ?? null,
      document: soldWinner?.document_number ?? null,
      street: null, number: null, complement: null, district: null, city: null, state: null,
    };
  }

  // Leiloeiro do edital da rodada vendida (edital único por processo/rodada; atribuição única por edital).
  private async resolveAuctioneerName(tenantId: string, processId: string, roundNumber: number): Promise<string | null> {
    const edict = await this.client.auctionEdict.findFirst({
      where: { tenant_id: tenantId, process_id: processId, round_number: roundNumber },
      select: { official_auctioneer_assignments: { select: { official_auctioneer: { select: { name: true } } } } },
    });
    return edict?.official_auctioneer_assignments?.[0]?.official_auctioneer?.name ?? null;
  }

  // Documento do proprietário pela regra da 06a: papel OWNER vigente único cujo retrato confirma o nome do
  // processo; sem confirmação exata, ausência legítima (campo recorded), nunca palpite.
  private async resolveOwnerDocument(tenantId: string, processId: string, ownerName: string | null): Promise<string | null> {
    if (!ownerName || ownerName.trim() === "") return null;
    const roles = await this.client.processPartyRole.findMany({
      where: { tenant_id: tenantId, process_id: processId, role: "OWNER", ended_at: null },
      select: { party_id: true, snapshot: true },
    });
    const confirmed = roles.length === 1 && (roles[0].snapshot as { displayName?: unknown } | null)?.displayName === ownerName;
    if (!confirmed) return null;
    const party = await this.client.party.findFirst({ where: { tenant_id: tenantId, id: roles[0].party_id }, select: { document_key: true } });
    return party?.document_key ?? null;
  }

  // B-LEG-M06-06 — trilha de ato sem vínculo a pessoa (fonte (b)): audit_logs com autor, processo, documento
  // e motivo. Molde de appendReplacementAudit (auction-prisma): metadado só com ids opacos, sem nome/valor.
  async createActAuditLog(input: CreateDocumentActAuditInput): Promise<void> {
    await this.client.auditLog.create({
      data: {
        tenant_id: input.tenantId,
        actor_user_id: input.actorUserId,
        action: input.action,
        entity: input.entity,
        entity_id: input.entityId,
        metadata: input.metadata as Prisma.InputJsonValue,
      },
    });
  }

  // Interface completa: o caminho RLS usa RlsPrismaImpoundDocumentRepository.runInTransaction (withTenantRls).
  // Este método cobre o executor direto (PrismaClient) com o mesmo contrato transacional.
  runInTransaction<T>(_tenantId: string, work: (tx: ImpoundDocumentTransaction) => Promise<T>): Promise<T> {
    return this.client.$transaction((tx) => work(prismaTransactionForwarders(tx)));
  }
}

export class RlsPrismaImpoundDocumentRepository implements ImpoundDocumentRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  processExists(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).processExists(tenantId, processId));
  }

  findProcessScope(tenantId: string, processId: string): Promise<ImpoundDocumentProcessScope | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findProcessScope(tenantId, processId));
  }

  listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).listDocumentsForProcess(tenantId, processId));
  }

  findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findLatestByDocumentId(tenantId, processId, documentId));
  }

  findByDocumentIdAndVersion(tenantId: string, processId: string, documentId: string, version: number): Promise<ImpoundProcessDocument | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findByDocumentIdAndVersion(tenantId, processId, documentId, version));
  }

  listVersionsByDocumentId(tenantId: string, processId: string, documentId: string, page?: DocumentVersionsPage): Promise<readonly ImpoundProcessDocument[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).listVersionsByDocumentId(tenantId, processId, documentId, page));
  }

  createDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).createDocument(input));
  }

  createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).createDocumentVersion(input, nextVersion));
  }

  // B-LEG-M02-12 (12a) — UMA transação para snapshot + impressão + log de PII. withTenantRls abre um único
  // $transaction e fixa o GUC do tenant (RLS FORCE); o objeto opaco expõe só as 3 escritas permitidas no ato.
  runInTransaction<T>(tenantId: string, work: (tx: ImpoundDocumentTransaction) => Promise<T>): Promise<T> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => work(prismaTransactionForwarders(tx)));
  }

  findCompletedReleaseSubject(tenantId: string, processId: string, releasedAt?: Date): Promise<ReleaseDocumentSubject | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findCompletedReleaseSubject(tenantId, processId, releasedAt));
  }

  findEffectiveSaleSubject(tenantId: string, processId: string): Promise<AuctionDocumentSubject | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findEffectiveSaleSubject(tenantId, processId));
  }

  findRepairPresentationSubject(tenantId: string, processId: string, presentationId?: string): Promise<RepairPresentationDocumentSubject | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findRepairPresentationSubject(tenantId, processId, presentationId));
  }

  findJudicialReleaseSubject(tenantId: string, processId: string): Promise<JudicialReleaseDocumentSubject | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findJudicialReleaseSubject(tenantId, processId));
  }

  // B-LEG-M06-06 (06b · retrato) — o ato de entrega ao arrematante e a resolução do retrato, sob RLS forçado.
  // O serviço resolve o retrato pela transação de emissão; estas delegações cobrem a leitura do ato (payload
  // base da liberação e classificação de PII da impressão) e a simetria da interface.
  findAuctionReleaseAct(tenantId: string, processId: string): Promise<AuctionReleaseAct | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findAuctionReleaseAct(tenantId, processId));
  }

  resolveAuctionTermSnapshot(tenantId: string, processId: string, issuedAt: Date): Promise<DocumentPayload> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).resolveAuctionTermSnapshot(tenantId, processId, issuedAt));
  }
}

export async function createPrismaImpoundDocumentRepository(): Promise<RlsPrismaImpoundDocumentRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaImpoundDocumentRepository(prisma);
}

function mapDocument(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly document_id: string;
  readonly process_id: string;
  readonly document_type: string;
  readonly title: string;
  readonly version: number;
  readonly reason: string | null;
  readonly payload: Prisma.JsonValue;
  readonly issued_by: string | null;
  readonly issued_at: Date;
}): ImpoundProcessDocument {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    documentId: record.document_id,
    processId: record.process_id,
    documentType: record.document_type as ImpoundDocumentType,
    title: record.title,
    version: record.version,
    reason: record.reason ?? undefined,
    payload: (record.payload ?? {}) as Record<string, unknown>,
    issuedBy: record.issued_by ?? undefined,
    issuedAt: record.issued_at,
  };
}

function prismaTransactionForwarders(executor: Prisma.TransactionClient): ImpoundDocumentTransaction {
  const repo = new PrismaImpoundDocumentRepository(executor);
  const attachments = new PrismaAttachmentRepository(executor);
  async function inspectionPrintRepositories() {
    const [{ PrismaImpoundRepository }, { PrismaYardRepository }, { PrismaBranchRepository }] = await Promise.all([
      import("./impound-prisma.repository.js"),
      import("../yard/yard-prisma.repository.js"),
      import("../branches/branch-prisma.repository.js"),
    ]);
    return {
      impound: new PrismaImpoundRepository(executor),
      yards: new PrismaYardRepository(executor),
      branches: new PrismaBranchRepository(executor),
    };
  }

  const assertEntryScope: ImpoundDocumentTransaction["assertEntryScope"] = async (actor, processId) => {
    const locked = await executor.$queryRawUnsafe<Array<{ yard_id: string | null; profile_id: string | null }>>(
      'SELECT yard_id, profile_id FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
      actor.tenantId, processId,
    );
    const { readEffectiveReachInTx } = await import("../core-saas/access-scope/effective-reach.js");
    const { canAccessScopedResource } = await import("../core-saas/access-scope/user-access-scope.js");
    const access = await readEffectiveReachInTx(executor, actor);
    if (!locked[0] || !canAccessScopedResource(access, { yardId: locked[0].yard_id, authorityId: locked[0].profile_id })) {
      const { ImpoundDocumentError } = await import("./impound.document.types.js");
      throw new ImpoundDocumentError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
  };
  return {
    assertEntryScope,
    readEntryDocumentImage: async (document, slot) => {
      const [
        { readEntryDocumentImage }, { PrismaImpoundRepository },
        { PrismaChecklistRepository }, { PrismaImpoundChecklistLinkRepository },
      ] = await Promise.all([
        import("./impound.document-entry-image.js"), import("./impound-prisma.repository.js"),
        import("../checklists/checklist-prisma.repository.js"), import("./impound.checklist-link-prisma.repository.js"),
      ]);
      return readEntryDocumentImage(document, slot, {
        attachments, inspectionPhotos: new PrismaImpoundRepository(executor),
        checklists: new PrismaChecklistRepository(executor), links: new PrismaImpoundChecklistLinkRepository(executor),
      });
    },
    findStandaloneTransportPrint: async (tenantId, processId, printId) => {
      const print = await executor.processDocumentPrint.findFirst({
        where: { tenant_id: tenantId, process_id: processId, id: printId,
          document_type: "TRANSPORT_AUTHORIZATION", party_id: null },
        include: { versioned_document: true },
      });
      const document = print?.versioned_document;
      return document?.process_id === processId ? mapDocument(document) : undefined;
    },
    findLatestByDocumentId: (tenantId, processId, documentId) => repo.findLatestByDocumentId(tenantId, processId, documentId),
    findByDocumentIdAndVersion: (tenantId, processId, documentId, version) => repo.findByDocumentIdAndVersion(tenantId, processId, documentId, version),
    findRepairPresentationSubject: (tenantId, processId, presentationId) => repo.findRepairPresentationSubject(tenantId, processId, presentationId),
    resolveExitInspection: async (actor, processId) => {
      await assertEntryScope(actor, processId);
      const [{ PrismaChecklistRepository }, { PrismaReleaseRepository }] = await Promise.all([
        import("../checklists/checklist-prisma.repository.js"), import("../release/release-prisma.repository.js"),
      ]);
      const { tenantId, userId } = actor;
      const checklists = new PrismaChecklistRepository(executor);
      const releases = new PrismaReleaseRepository(executor);
      const release = await releases.findLatestReleaseByProcess(tenantId, processId);
      const releaseProof = release?.kind === "STANDARD" && ["IN_PROGRESS", "AUTHORIZED", "COMPLETED"].includes(release.status)
        ? { id: release.id, createdAt: release.createdAt, recipientPartyId: release.recipientPartyId ?? null,
            recipientVersion: await releases.readRecipientVersion(tenantId, processId, release.id) }
        : undefined;
      const source = await checklists.getCurrentYardExitRun({ tenantId, processId });
      const snapshot = await snapshotExitInspection(processId, source, releaseProof, checklists);
      const issuer = await executor.user.findFirstOrThrow({
        where: { tenant_id: tenantId, id: userId }, select: { name: true },
      });
      const [{ impound, yards, branches }, { buildExitInspectionPrint }] = await Promise.all([
        inspectionPrintRepositories(), import("./impound.document-exit-inspection-print.js"),
      ]);
      const process = await impound.findProcessById(tenantId, processId);
      if (!process || !source) throw new Error("Exit inspection source disappeared during issuance.");
      const print = await buildExitInspectionPrint(process, source, {
        yards, branches, checklists,
        readPlatform: async (tenantId, processId) => (await impound.getOperationalProfile(tenantId, processId))?.removalPlatformType,
        retainLogo: (tenantId, branchId, attachmentId) =>
          attachments.markRetainedForBranchDocument(tenantId, branchId, attachmentId, EXIT_DOCUMENT_LOGO_RETENTION.EXIT_INSPECTION_TERM),
      });
      return { ...snapshot, issuerDisplayLabel: issuer.name, documentFields: { ...snapshot.documentFields, print } };
    },
    resolveEntryInspection: async (actor, processId) => {
      await assertEntryScope(actor, processId);
      const [
        { impound: source, yards, branches }, { buildInspectionVersionSnapshot }, { buildEntryInspectionPrint },
        { PrismaImpoundChecklistLinkRepository }, { PrismaChecklistRepository },
      ] = await Promise.all([
        inspectionPrintRepositories(), import("./impound.repository.js"),
        import("./impound.document-entry-print.js"), import("./impound.checklist-link-prisma.repository.js"),
        import("../checklists/checklist-prisma.repository.js"),
      ]);
      const inspection = await source.findInspectionByProcess(actor.tenantId, processId);
      if (!inspection?.completedAt) {
        const { ImpoundDocumentError } = await import("./impound.document.types.js");
        throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "inspection_not_completed", "A vistoria de entrada ainda não foi concluída.");
      }
      const issuer = await executor.user.findFirstOrThrow({
        where: { tenant_id: actor.tenantId, id: actor.userId }, select: { name: true },
      });
      const versions = await source.listInspectionVersions(actor.tenantId, processId);
      let version = versions.at(-1);
      if (!version) {
        const photos = await source.listInspectionPhotos(actor.tenantId, inspection.id);
        const snapshot = buildInspectionVersionSnapshot(inspection, photos);
        const row = await executor.intakeInspectionVersion.create({ data: {
          tenant_id: actor.tenantId, process_id: processId, inspection_id: inspection.id,
          version: 1, state: "ORIGINAL", snapshot: snapshot as unknown as Prisma.InputJsonValue,
          author_id: inspection.completedBy ?? null,
        } });
        version = { id: row.id, tenantId: row.tenant_id, processId: row.process_id,
          inspectionId: row.inspection_id, version: row.version, state: "ORIGINAL",
          snapshot, authorId: row.author_id ?? undefined, createdAt: row.created_at };
      }
      const process = await source.findProcessById(actor.tenantId, processId);
      if (!process) throw new Error("process disappeared while resolving document");
      const print = await buildEntryInspectionPrint(process, version.snapshot, {
        yards, branches,
        checklistLinks: new PrismaImpoundChecklistLinkRepository(executor),
        checklists: new PrismaChecklistRepository(executor), attachments,
        retainImages: (tenantId, references) => attachments.markRetainedForEntryInspection(tenantId, references),
      });
      return { version, issuerDisplayLabel: issuer.name, print };
    },
    resolveExitDocument: async (actor, processId, documentType, partyId) => {
      // O status e o contador da cadeia só são lidos depois da trava da linha do processo.
      const rows = await executor.$queryRawUnsafe<Array<{ custody_seq_head: number }>>(
        'SELECT custody_seq_head FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
        actor.tenantId, processId,
      );
      if (!rows[0]) throw new Error("process disappeared while resolving document");
      const { buildTransactionalProcessDocumentService } = await import("../parties/process-document.service.js");
      const service = await buildTransactionalProcessDocumentService(executor);
      const fields = documentType === "TRANSPORT_AUTHORIZATION" && partyId !== null
        ? await service.resolveTransportAuthorization(actor, processId, partyId)
        : await service.issue(actor, processId, documentType, {}, (tenantId, branchId, attachmentId) =>
          attachments.markRetainedForBranchDocument(tenantId, branchId, attachmentId, EXIT_DOCUMENT_LOGO_RETENTION[documentType]));
      return { fields, sourceVersion: rows[0].custody_seq_head };
    },
    createVersionedDocument: (input) => repo.createDocument(input),
    createDocumentVersion: (input, nextVersion) => repo.createDocumentVersion(input, nextVersion),
    createPrint: (input) => repo.createPrint(input),
    createPersonalDataAccessLog: (input) => repo.createPersonalDataAccessLog(input),
    findCommitmentWinnerParty: (tenantId, processId, soldRound) => repo.findCommitmentWinnerParty(tenantId, processId, soldRound),
    createActAuditLog: (input) => repo.createActAuditLog(input),
    // B-LEG-M06-06 (06b · retrato) — o retrato é resolvido DENTRO da transação de emissão: as leituras do dia
    // rodam no mesmo executor (RLS fixado, mesmo lock); fora daqui o retrato não vale (mutação MU1).
    resolveAuctionTermSnapshot: (tenantId, processId, issuedAt) => repo.resolveAuctionTermSnapshot(tenantId, processId, issuedAt),
    // G4 (dinheiro) — leitura única (venda + assinante) na transação, sob a trava do processo (FOR UPDATE).
    resolveAuctionCommitmentIssuance: (tenantId, processId, issuedAt) => repo.resolveAuctionCommitmentIssuance(tenantId, processId, issuedAt),
  };
}

function mapPrint(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly document_type: string;
  readonly party_id: string | null;
  readonly party_role: string | null;
  readonly party_role_id: string | null;
  readonly with_personal_data: boolean;
  readonly printed_by: string;
  readonly printed_at: Date;
  readonly versioned_document_id: string | null;
}): ProcessDocumentPrintRecord {
  if (record.versioned_document_id === null) {
    // Invariante da emissão 12a: toda nova impressão aponta para a versão imutável que prova o conteúdo.
    throw new Error("process_document_print without versioned_document_id is not supported by the 12a emission path");
  }
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    documentType: record.document_type as ImpoundDocumentType,
    partyId: record.party_id,
    partyRole: record.party_role,
    partyRoleId: record.party_role_id,
    withPersonalData: record.with_personal_data,
    printedBy: record.printed_by,
    printedAt: record.printed_at,
    versionedDocumentId: record.versioned_document_id,
  };
}

// ── B-LEG-M06-06 (06b · retrato) — auxiliares PUROS da resolução Prisma ──
/** Endereço do timbre no formato do molde antigo: `logradouro, número - bairro - cidade - UF`, sem parte vazia. */
function joinTermAddress(street: string | null, number: string | null, district: string | null, city: string | null, state: string | null): string | null {
  const first = [street, number].map((part) => part?.trim() ?? "").filter((part) => part !== "").join(", ");
  const parts = [first, district?.trim() ?? "", city?.trim() ?? "", state?.trim() ?? ""].filter((part) => part !== "");
  return parts.length === 0 ? null : parts.join(" - ");
}
