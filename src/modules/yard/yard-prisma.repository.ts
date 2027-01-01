import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
} from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { LIVE_INTENT_STATUSES } from "../impound-payments/impound-payment.types.js";
import { assertYardAccountOnUpdate, sharedAccountError, yardAccountInUseByOnlinePayment, type YardRepository } from "./yard.repository.js";
import type {
  AllocateSpotInput,
  CreateYardAreaInput,
  CreateYardInput,
  CreateYardSpotInput,
  ListYardAreaInput,
  ListYardInput,
  ListYardResult,
  ListYardSpotByYardInput,
  ListYardSpotInput,
  MoveSpotInput,
  SpotStatus,
  UpdateYardAreaInput,
  UpdateYardInput,
  UpdateYardSpotInput,
  VacateSpotInput,
  VehicleClass,
  Yard,
  YardAccountLink,
  YardArea,
  YardAreaKind,
  YardBranchRef,
  YardSpot,
} from "./yard.types.js";
import { spotProcessMismatchError, YardError } from "./yard.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type LockedSpotRow = {
  readonly status: string;
  readonly current_process_id: string | null;
};

export class PrismaYardRepository implements YardRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async createYard(input: CreateYardInput): Promise<Yard> {
    try {
      const created = await this.client.yard.create({
        data: {
          tenant_id: input.tenantId,
          branch_id: input.branchId,
          yard_group_id: input.yardGroupId ?? null,
          name: input.name,
          address: input.address,
          capacity_hint: input.capacityHint ?? null,
          timezone: input.timezone,
          active: input.active ?? true,
          term_template: input.termTemplate ?? "DEFAULT",
          term_template_user_selected: input.termTemplate !== undefined,
          police_station_id: input.policeStationId ?? null,
          financial_account_id: input.financialAccountId ?? null,
          document: input.document ?? null,
          legal_name: input.legalName ?? null,
          trade_name: input.tradeName ?? null,
          city_ibge_code: input.cityIbgeCode ?? null,
          street: input.street ?? null,
          address_number: input.addressNumber ?? null,
          address_complement: input.addressComplement ?? null,
          address_neighborhood: input.addressNeighborhood ?? null,
          address_city: input.addressCity ?? null,
          address_state: input.addressState ?? null,
          zip_code: input.zipCode ?? null,
          phone: input.phone ?? null,
          email: input.email ?? null,
          manager_name: input.managerName ?? null,
          manager_document: input.managerDocument ?? null,
          bank_code: input.bankCode ?? null,
          bank_agency: input.bankAgency ?? null,
          bank_agency_digit: input.bankAgencyDigit ?? null,
          bank_account: input.bankAccount ?? null,
          bank_account_digit: input.bankAccountDigit ?? null,
          bank_account_type: input.bankAccountType ?? null,
          latitude: input.latitude ?? null,
          longitude: input.longitude ?? null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapYard(created);
    } catch (error) {
      throw translateYardError(error);
    }
  }

  async listYards(input: ListYardInput): Promise<ListYardResult> {
    const where = buildYardWhere(input);
    const [items, total] = await Promise.all([
      this.client.yard.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.yard.count({ where }),
    ]);
    return { items: items.map(mapYard), total, limit: input.limit, offset: input.offset };
  }

  async findYardById(tenantId: string, yardId: string): Promise<Yard | undefined> {
    const yard = await this.client.yard.findFirst({ where: { tenant_id: tenantId, id: yardId } });
    return yard ? mapYard(yard) : undefined;
  }

  // B-PATIO-FILIAL-OBRIGATORIA — filtro explícito de organização (além da RLS): filial alheia = não encontrada.
  async findBranchForYard(tenantId: string, branchId: string): Promise<YardBranchRef | undefined> {
    const branch = await this.client.branch.findFirst({
      where: { tenant_id: tenantId, id: branchId },
      select: { id: true, kind: true, status: true },
    });
    return branch ?? undefined;
  }

  async updateYard(input: UpdateYardInput): Promise<Yard | undefined> {
    try {
      // J1154-G1 — o pátio que atende órgão com acesso ativo não é desativado. Primeiro prende o pátio (espera o pedido do
      // órgão que já o escolheu), e só no comando seguinte conta: num comando só, a conta seria a de antes da espera.
      if (input.active === false) {
        const [current] = await this.client.$queryRaw<Array<{ active: boolean; branch_id: string }>>`SELECT active, branch_id FROM yards WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.yardId}::uuid FOR NO KEY UPDATE`;
        if (input.expectedBranchId !== undefined && current?.branch_id !== input.expectedBranchId) return undefined;
        const serving = current?.active
          ? await this.client.$queryRaw<Array<{ id: string }>>`SELECT c.id FROM authority_credentials c JOIN authority_units u ON u.tenant_id = c.tenant_id AND u.id = c.authority_unit_id WHERE c.tenant_id = ${input.tenantId}::uuid AND c.status = 'ACTIVE' AND u.default_yard_id = ${input.yardId}::uuid LIMIT 1`
          : [];
        if (serving.length > 0) throw new YardError(409, "YARD_CONFLICT", "yard_serves_authority_units", "Este pátio atende unidades de órgãos com acesso ativo. Troque o pátio delas ou suspenda as credenciais em Credenciais da autoridade antes de desativar."); // CHAMADO-PATIO:desativar
      }
      const updated = await this.client.yard.updateManyAndReturn({
        where: {
          tenant_id: input.tenantId,
          id: input.yardId,
          ...(input.expectedBranchId === undefined ? {} : { branch_id: input.expectedBranchId }),
        },
        data: compact({
          branch_id: input.branchId,
          yard_group_id: input.yardGroupId,
          name: input.name,
          address: input.address,
          capacity_hint: input.capacityHint,
          timezone: input.timezone,
          active: input.active,
          term_template: input.termTemplate,
          term_template_user_selected: input.termTemplate === undefined ? undefined : true,
          police_station_id: input.policeStationId,
          financial_account_id: input.financialAccountId,
          document: input.document,
          legal_name: input.legalName,
          trade_name: input.tradeName,
          city_ibge_code: input.cityIbgeCode,
          street: input.street,
          address_number: input.addressNumber,
          address_complement: input.addressComplement,
          address_neighborhood: input.addressNeighborhood,
          address_city: input.addressCity,
          address_state: input.addressState,
          zip_code: input.zipCode,
          phone: input.phone,
          email: input.email,
          manager_name: input.managerName,
          manager_document: input.managerDocument,
          bank_code: input.bankCode,
          bank_agency: input.bankAgency,
          bank_agency_digit: input.bankAgencyDigit,
          bank_account: input.bankAccount,
          bank_account_digit: input.bankAccountDigit,
          bank_account_type: input.bankAccountType,
          latitude: input.latitude,
          longitude: input.longitude,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapYard(updated[0]) : undefined;
    } catch (error) {
      throw translateYardError(error);
    }
  }

  async createArea(input: CreateYardAreaInput): Promise<YardArea> {
    try {
      const created = await this.client.yardArea.create({
        data: {
          tenant_id: input.tenantId,
          yard_id: input.yardId,
          parent_id: input.parentId ?? null,
          kind: input.kind,
          name: input.name,
          covered: input.covered ?? false,
          vehicle_class: input.vehicleClass ?? "ANY",
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapArea(created);
    } catch (error) {
      throw translateYardError(error);
    }
  }

  async listAreasByYard(input: ListYardAreaInput): Promise<readonly YardArea[]> {
    const rows = await this.client.yardArea.findMany({
      where: { tenant_id: input.tenantId, yard_id: input.yardId },
      orderBy: [{ created_at: "asc" }],
    });
    return rows.map(mapArea);
  }

  async findAreaById(tenantId: string, areaId: string): Promise<YardArea | undefined> {
    const area = await this.client.yardArea.findFirst({ where: { tenant_id: tenantId, id: areaId } });
    return area ? mapArea(area) : undefined;
  }

  async updateArea(input: UpdateYardAreaInput): Promise<YardArea | undefined> {
    try {
      const updated = await this.client.yardArea.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.areaId },
        data: compact({
          name: input.name,
          covered: input.covered,
          vehicle_class: input.vehicleClass,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapArea(updated[0]) : undefined;
    } catch (error) {
      throw translateYardError(error);
    }
  }

  async createSpot(input: CreateYardSpotInput): Promise<YardSpot> {
    try {
      const created = await this.client.yardSpot.create({
        data: {
          tenant_id: input.tenantId,
          area_id: input.areaId,
          code: input.code,
          covered: input.covered ?? false,
          vehicle_class: input.vehicleClass ?? "ANY",
          status: "FREE",
          current_process_id: null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapSpot(created);
    } catch (error) {
      throw translateYardError(error);
    }
  }

  async listSpotsByArea(input: ListYardSpotInput): Promise<readonly YardSpot[]> {
    const rows = await this.client.yardSpot.findMany({
      where: { tenant_id: input.tenantId, area_id: input.areaId },
      orderBy: [{ code: "asc" }],
    });
    return rows.map(mapSpot);
  }

  async listSpotsByYard(input: ListYardSpotByYardInput): Promise<readonly YardSpot[]> {
    const rows = await this.client.yardSpot.findMany({
      where: { tenant_id: input.tenantId, area: { yard_id: input.yardId } },
      orderBy: [{ code: "asc" }],
    });
    return rows.map(mapSpot);
  }

  async findSpotById(tenantId: string, spotId: string): Promise<YardSpot | undefined> {
    const spot = await this.client.yardSpot.findFirst({ where: { tenant_id: tenantId, id: spotId } });
    return spot ? mapSpot(spot) : undefined;
  }

  async updateSpot(input: UpdateYardSpotInput): Promise<YardSpot | undefined> {
    const current = await this.client.yardSpot.findFirst({ where: { tenant_id: input.tenantId, id: input.spotId } });
    if (!current) return undefined;
    if (input.status !== undefined && current.status === "OCCUPIED") {
      throw new YardError(409, "SPOT_OCCUPIED", "spot_occupied", "Cannot change the status of an occupied spot; vacate it first.");
    }
    try {
      const updated = await this.client.yardSpot.update({
        where: { id: input.spotId },
        data: compact({
          code: input.code,
          covered: input.covered,
          vehicle_class: input.vehicleClass,
          status: input.status,
          updated_by: input.updatedBy,
        }),
      });
      return mapSpot(updated);
    } catch (error) {
      throw translateYardError(error);
    }
  }

  // I1a — lock de linha (FOR UPDATE) + guarda de status='FREE' na MESMA transação. Concorrentes na MESMA vaga
  // serializam no lock; a 2ª tx re-lê OCCUPIED -> 409 SPOT_NOT_FREE.
  // I1b — o índice PARCIAL único (tenant_id, current_process_id) barra o MESMO processId em 2 vagas: o UPDATE
  // viola o índice (pg 23505 -> Prisma P2002) -> 409 PROCESS_ALREADY_PARKED.
  async allocate(input: AllocateSpotInput): Promise<YardSpot> {
    const locked = await this.lockSpot(input.tenantId, input.spotId);
    if (!locked) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Yard spot was not found.");
    }
    if (locked.status !== "FREE") {
      throw new YardError(409, "SPOT_NOT_FREE", "spot_not_free", "The spot is not free.");
    }
    try {
      const updated = await this.client.yardSpot.update({
        where: { id: input.spotId },
        data: { status: "OCCUPIED", current_process_id: input.processId, updated_by: input.actorId ?? null },
      });
      return mapSpot(updated);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new YardError(409, "PROCESS_ALREADY_PARKED", "process_already_parked", "The process is already parked in another spot.");
      }
      throw translateYardError(error);
    }
  }

  async vacate(input: VacateSpotInput): Promise<YardSpot> {
    const locked = await this.lockSpot(input.tenantId, input.spotId);
    if (!locked) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Yard spot was not found.");
    }
    if (locked.status !== "OCCUPIED") {
      throw new YardError(409, "SPOT_NOT_OCCUPIED", "spot_not_occupied", "The spot is not occupied.");
    }
    if (input.expectedProcessId !== undefined && locked.current_process_id !== input.expectedProcessId) throw spotProcessMismatchError(); // vaga do processo vacate prisma
    const updated = await this.client.yardSpot.update({
      where: { id: input.spotId },
      data: { status: "FREE", current_process_id: null, updated_by: input.actorId ?? null },
    });
    return mapSpot(updated);
  }

  async move(input: MoveSpotInput): Promise<YardSpot> {
    if (input.fromSpotId === input.toSpotId) {
      throw new YardError(400, "YARD_INVALID", "invalid_move", "fromSpotId and toSpotId must differ.");
    }
    // Trava as 2 vagas em ordem determinística (anti-deadlock entre moves concorrentes cruzados).
    const [firstId, secondId] = [input.fromSpotId, input.toSpotId].sort();
    await this.lockSpot(input.tenantId, firstId);
    await this.lockSpot(input.tenantId, secondId);

    const from = await this.client.yardSpot.findFirst({ where: { tenant_id: input.tenantId, id: input.fromSpotId } });
    if (!from) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Source yard spot was not found.");
    }
    const to = await this.client.yardSpot.findFirst({ where: { tenant_id: input.tenantId, id: input.toSpotId } });
    if (!to) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Destination yard spot was not found.");
    }
    if (from.status !== "OCCUPIED" || from.current_process_id === null) {
      throw new YardError(409, "SPOT_NOT_OCCUPIED", "spot_not_occupied", "The source spot is not occupied.");
    }
    if (input.expectedProcessId !== undefined && from.current_process_id !== input.expectedProcessId) throw spotProcessMismatchError(); // vaga do processo move prisma
    if (to.status !== "FREE") {
      throw new YardError(409, "SPOT_NOT_FREE", "spot_not_free", "The destination spot is not free.");
    }

    const processId = from.current_process_id;
    // Limpa a origem ANTES de setar o destino, senão o partial-unique dispara no meio.
    await this.client.yardSpot.update({
      where: { id: input.fromSpotId },
      data: { status: "FREE", current_process_id: null, updated_by: input.actorId ?? null },
    });
    const moved = await this.client.yardSpot.update({
      where: { id: input.toSpotId },
      data: { status: "OCCUPIED", current_process_id: processId, updated_by: input.actorId ?? null },
    });
    return mapSpot(moved);
  }

  private async lockSpot(tenantId: string, spotId: string): Promise<LockedSpotRow | undefined> {
    const rows = await this.client.$queryRaw<LockedSpotRow[]>`
      SELECT status, current_process_id
      FROM yard_spots
      WHERE tenant_id = ${tenantId}::uuid AND id = ${spotId}::uuid
      FOR UPDATE
    `;
    return rows[0];
  }
}

const anyUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AccountTarget = { readonly yardId: string } | { readonly branchId: string };
type LockedAccountTarget = { readonly id: string | null; readonly branch_id: string | null; readonly financial_account_id: string | null; readonly active: boolean };
type LinkedYardRow = { readonly id: string; readonly branch_id: string | null; readonly name: string };
type AccountCheck = { readonly previousAccountId: string | null; readonly newAccountId: string | null; readonly shared: boolean };
type AccountChange = AccountCheck & { readonly tenantId: string; readonly yardId: string; readonly actorUserId: string };

// B-GRV-PATIO-CONTA-ALHEIA — o dinheiro do balcão cai na conta cadastrada no pátio, então ligar uma conta é decidir
// para onde o dinheiro vai. A conferência, a gravação e o registro correm na MESMA transação: ou saem os três, ou nenhum.
async function withAccountCheck<T extends Yard | undefined>(
  tx: Prisma.TransactionClient,
  input: CreateYardInput | UpdateYardInput,
  target: AccountTarget,
  write: () => Promise<T>,
): Promise<T> {
  const link = input.accountLink;
  if (input.financialAccountId !== undefined && link === undefined) throw accountCheckMissing(); // sem conferencia
  const current = link || ("yardId" in target && input.active === true)
    ? await lockAccountTarget(tx, input.tenantId, target)
    : undefined;
  if (link && !current) throw yardNotFound();
  if (current && "yardId" in target) {
    assertYardAccountOnUpdate(
      { active: current.active, financialAccountId: current.financial_account_id ?? undefined },
      input.active,
      input.financialAccountId,
    );
  }
  const check = link && current
    ? await checkAccountLink(tx, input.tenantId, current, input.financialAccountId ?? null, link)
    : undefined;
  const yard = await write();
  if (check && yard && link) {
    const change: AccountChange = { ...check, tenantId: input.tenantId, yardId: yard.id, actorUserId: link.actorUserId };
    await recordAccountChange(tx, change); // registro junto
  }
  return yard;
}

// Ordem única das travas: pátio → pessoa → conta. O pátio fica com FOR NO KEY UPDATE, e não FOR UPDATE, porque a troca
// de concessões prende a pessoa e depois consulta o pátio pela chave estrangeira: com FOR UPDATE as duas se travariam. A
// conta fica presa para que duas pessoas ligando a mesma conta livre a dois pátios não passem as duas sem confirmar.
async function checkAccountLink(
  tx: Prisma.TransactionClient,
  tenantId: string,
  current: LockedAccountTarget,
  accountId: string | null,
  { actorUserId, confirmShared }: YardAccountLink,
  previewLinks?: readonly LinkedYardRow[],
): Promise<AccountCheck | undefined> {
  if (accountId === current.financial_account_id) return; // conta igual

  if (!anyUuid.test(actorUserId)) throw yardNotFound();
  const users = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${actorUserId}::uuid ${previewLinks ? Prisma.empty : Prisma.sql`FOR SHARE /* patio-conta scope-lock */`}
  `;
  if (users.length === 0) throw yardNotFound();
  const scope = await resolveActorAccessScope(
    { listByUserForTenant: (userId, tenant) => resolveCanonicalUserAccessScopes(tx, userId, tenant) },
    { userId: actorUserId, tenantId },
  );
  if (!canSeeYard(scope, current)) throw yardNotFound();

  // D-DONO-0101-UM-CAIXA-POR-PATIO: a troca da conta não abre espaço para outro caixa.
  // O pátio já está preso por withAccountCheck, na mesma transação da gravação e auditoria.
  if (accountId !== null && current.id) {
    const openCash = await tx.financialCashSession.findFirst({ where: { tenant_id: tenantId, yard_id: current.id, status: "open" }, select: { id: true } });
    if (openCash) throw new YardError(409, "YARD_ACCOUNT_IN_USE", "yard_account_in_use", "Feche o caixa deste pátio antes de trocar a conta.");
  }

  const change = { previousAccountId: current.financial_account_id, newAccountId: accountId };
  if (!scope.organizationWide) {
    if (accountId === null) throw accountLinkForbidden(); // retirar a conta
  }
  if (accountId === null && current.id && current.financial_account_id) {
    await tx.$queryRaw`
      SELECT id FROM financial_accounts
      WHERE tenant_id = ${tenantId}::uuid AND id = ${current.financial_account_id}::uuid
      FOR NO KEY UPDATE /* patio-conta account-lock */
    `;
    const openCash = await tx.financialCashSession.findFirst({ where: { tenant_id: tenantId, yard_id: current.id, account_id: current.financial_account_id, status: "open" }, select: { id: true } });
    if (openCash) throw new YardError(409, "YARD_ACCOUNT_IN_USE", "yard_account_in_use", "A conta do pátio está em uso por um caixa aberto.");
    const openCharge = await tx.processCharge.findFirst({ where: { tenant_id: tenantId, settled_at: null, process: { yard_id: current.id } }, select: { id: true } });
    if (openCharge) throw new YardError(409, "YARD_ACCOUNT_IN_USE", "yard_account_in_use", "A conta do pátio está em uso por uma cobrança aberta.");
    const settlement = await tx.financialEntry.findFirst({ where: { tenant_id: tenantId, yard_id: current.id, account_id: current.financial_account_id, deleted_at: null, OR: [{ title_id: { not: null } }, { settlement_batch_id: { not: null } }] }, select: { id: true } });
    if (settlement) throw new YardError(409, "YARD_ACCOUNT_IN_USE", "yard_account_in_use", "A conta do pátio está em uso por uma liquidação.");
    const onlinePayment = await tx.impoundPaymentIntent.findFirst({
      where: {
        tenant_id: tenantId,
        process: { yard_id: current.id },
        OR: [{ status: { in: [...LIVE_INTENT_STATUSES] } }, { held_amount: { gt: 0 } }],
      },
      select: { id: true },
    });
    if (onlinePayment) throw yardAccountInUseByOnlinePayment();
  }
  if (accountId === null) return { ...change, shared: false };

  const accounts = await tx.$queryRaw<Array<{ status: string; is_active: boolean }>>`
    SELECT status, is_active FROM financial_accounts
    WHERE tenant_id = ${tenantId}::uuid AND id = ${accountId}::uuid
    ${previewLinks ? Prisma.empty : Prisma.sql`FOR NO KEY UPDATE /* patio-conta account-lock */`}
  `;
  const linked = await tx.$queryRaw<LinkedYardRow[]>`
    SELECT id, branch_id, name FROM yards
    WHERE tenant_id = ${tenantId}::uuid AND financial_account_id = ${accountId}::uuid
    ORDER BY name, id
  `;
  const others = [...linked, ...(previewLinks ?? [])].filter((yard) => yard.id !== current.id);
  // O restrito só usa conta que já serve a um pátio dele. Alheia, sem pátio, de outra organização e inexistente recebem a
  // MESMA resposta, antes de qualquer outra conferência: a recusa não conta nada sobre a conta.
  const servesScope = scope.organizationWide || others.some((yard) => canSeeYard(scope, yard));
  if (!servesScope) throw invalidFinancialAccountReference(); // conta alheia
  const account = accounts[0];
  if (!account) throw invalidFinancialAccountReference();
  if (!account.is_active || account.status !== "active") throw accountInactive();
  if (others.length > 0) {
    const sharedAccountConfirmationRequired = (yardNames: readonly string[]) =>
      sharedAccountError({
        yardNames,
        ...(others.some((yard) => !canSeeYard(scope, yard)) ? { hasYardsOutOfReach: true as const } : {}),
        ...(scope.organizationWide ? { yardCount: others.length } : {}),
      });
    const visibleNames = others.filter((yard) => canSeeYard(scope, yard)).map((yard) => yard.name); // nomes no alcance
    if (!confirmShared) throw sharedAccountConfirmationRequired(visibleNames); // conta dividida
  }
  return { ...change, shared: others.length > 0 };
}

/** O pátio a editar, já preso. Na criação ainda não há pátio: vale a filial em que ele vai nascer. */
async function lockAccountTarget(
  tx: Prisma.TransactionClient,
  tenantId: string,
  target: AccountTarget,
): Promise<LockedAccountTarget | undefined> {
  if ("branchId" in target) return { id: null, branch_id: target.branchId, financial_account_id: null, active: false };
  const yards = await tx.$queryRaw<LockedAccountTarget[]>`
    SELECT id, branch_id, financial_account_id, active FROM yards
    WHERE tenant_id = ${tenantId}::uuid AND id = ${target.yardId}::uuid
    FOR NO KEY UPDATE /* patio-conta yard-lock */
  `;
  return yards[0];
}

function canSeeYard(scope: EffectiveUserAccessScope, yard: { readonly id: string | null; readonly branch_id: string | null }): boolean {
  return canAccessScopedResource(scope, { branchId: yard.branch_id, yardId: yard.id });
}

/** Só os identificadores: agência, número e nome da conta nunca entram no registro. */
async function recordAccountChange(tx: Prisma.TransactionClient, change: AccountChange): Promise<void> {
  await tx.auditLog.create({
    data: {
      tenant_id: change.tenantId,
      actor_user_id: change.actorUserId,
      action: "yard.financial_account_changed",
      entity: "yard",
      entity_id: change.yardId,
      metadata: {
        previousAccountId: change.previousAccountId,
        newAccountId: change.newAccountId,
        sharedAccount: change.shared,
      },
    },
  });
}

function yardNotFound(): YardError {
  return new YardError(404, "YARD_NOT_FOUND", "not_found", "Yard was not found.");
}

function invalidFinancialAccountReference(): YardError {
  return new YardError(400, "YARD_INVALID", "invalid_financial_account_reference", "The referenced financial account does not exist for this tenant.");
}

function accountLinkForbidden(): YardError {
  return new YardError(403, "YARD_ACCOUNT_FORBIDDEN", "account_link_forbidden", "Only organization-wide access can remove the yard financial account.");
}

function accountInactive(): YardError {
  return new YardError(422, "YARD_ACCOUNT_INVALID", "financial_account_inactive", "The financial account is inactive.");
}

/** Falha de programação, não da pessoa: alguém gravou a conta sem passar pela conferência. */
function accountCheckMissing(): YardError {
  return new YardError(500, "YARD_ACCOUNT_CHECK_MISSING", "account_check_missing", "The yard financial account cannot be written without its check.");
}

async function checkYardCreationGroup(tx: Prisma.TransactionClient, input: CreateYardInput, lock: boolean) {
  if (input.yardGroupId) {
    const groups = await tx.$queryRaw<Array<{ active: boolean }>>`
      SELECT active FROM yard_groups WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.yardGroupId}::uuid ${lock ? Prisma.sql`FOR SHARE` : Prisma.empty}`;
    if (!groups[0]?.active) throw new YardError(422, "YARD_GROUP_NOT_AVAILABLE", "yard_group_not_available", "The yard group is not available.");
  }
}

export async function inspectYardCreationInTransaction(
  tx: Prisma.TransactionClient, input: CreateYardInput, projectedLinks: readonly LinkedYardRow[],
) {
  await checkYardCreationGroup(tx, input, false);
  if (input.financialAccountId !== undefined && !input.accountLink) throw accountCheckMissing();
  if (input.accountLink) {
    const target = { id: null, branch_id: input.branchId, financial_account_id: null, active: false };
    await checkAccountLink(tx, input.tenantId, target, input.financialAccountId ?? null, input.accountLink, projectedLinks);
  }
}

/** Cria com as conferências e a auditoria do pátio na transação do chamador. */
export async function createYardInTransaction(tx: Prisma.TransactionClient, input: CreateYardInput): Promise<Yard> {
  await checkYardCreationGroup(tx, input, true);
  return withAccountCheck(tx, input, { branchId: input.branchId }, () => new PrismaYardRepository(tx).createYard(input));
}

// Wrapper RLS: cada método abre uma transação com o contexto app.current_tenant_id (setTenantRlsContext).
// A ocupação (allocate/vacate/move) roda TODO o fluxo transacional (FOR UPDATE + guarda + update) numa só tx.
export class RlsPrismaYardRepository implements YardRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  createYard(input: CreateYardInput): Promise<Yard> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => createYardInTransaction(tx, input));
  }

  listYards(input: ListYardInput): Promise<ListYardResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).listYards(input));
  }

  findYardById(tenantId: string, yardId: string): Promise<Yard | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardRepository(tx).findYardById(tenantId, yardId));
  }

  updateYard(input: UpdateYardInput): Promise<Yard | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const exigirGrupoAtivo = async (groupId: string): Promise<void> => {
        const groups = await tx.$queryRaw<Array<{ active: boolean }>>`
          SELECT active FROM yard_groups WHERE tenant_id = ${input.tenantId}::uuid AND id = ${groupId}::uuid FOR SHARE`;
        if (!groups[0]?.active) throw new YardError(422, "YARD_GROUP_NOT_AVAILABLE", "yard_group_not_available", "The yard group is not available.");
      };
      // Grupo só vem no input quando há mudança: trava o grupo ANTES de gravar. Sem mudança, grupo legado inativo segue editável.
      if (input.yardGroupId) await exigirGrupoAtivo(input.yardGroupId);
      return withAccountCheck(tx, input, { yardId: input.yardId }, async () => {
        const updated = await new PrismaYardRepository(tx).updateYard(input);
        // Reativar também exige grupo ativo: conferido com o pátio já preso pela escrita; a recusa desfaz tudo.
        if (!input.yardGroupId && input.active === true && updated?.yardGroupId) await exigirGrupoAtivo(updated.yardGroupId);
        return updated;
      });
    });
  }

  findBranchForYard(tenantId: string, branchId: string): Promise<YardBranchRef | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardRepository(tx).findBranchForYard(tenantId, branchId));
  }

  createArea(input: CreateYardAreaInput): Promise<YardArea> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).createArea(input));
  }

  listAreasByYard(input: ListYardAreaInput): Promise<readonly YardArea[]> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).listAreasByYard(input));
  }

  findAreaById(tenantId: string, areaId: string): Promise<YardArea | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardRepository(tx).findAreaById(tenantId, areaId));
  }

  updateArea(input: UpdateYardAreaInput): Promise<YardArea | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).updateArea(input));
  }

  createSpot(input: CreateYardSpotInput): Promise<YardSpot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).createSpot(input));
  }

  listSpotsByArea(input: ListYardSpotInput): Promise<readonly YardSpot[]> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).listSpotsByArea(input));
  }

  listSpotsByYard(input: ListYardSpotByYardInput): Promise<readonly YardSpot[]> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).listSpotsByYard(input));
  }

  findSpotById(tenantId: string, spotId: string): Promise<YardSpot | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardRepository(tx).findSpotById(tenantId, spotId));
  }

  updateSpot(input: UpdateYardSpotInput): Promise<YardSpot | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).updateSpot(input));
  }

  allocate(input: AllocateSpotInput): Promise<YardSpot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).allocate(input));
  }

  vacate(input: VacateSpotInput): Promise<YardSpot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).vacate(input));
  }

  move(input: MoveSpotInput): Promise<YardSpot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardRepository(tx).move(input));
  }
}

export async function createPrismaYardRepository(): Promise<RlsPrismaYardRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaYardRepository(prisma);
}

function buildYardWhere(input: ListYardInput): Prisma.YardWhereInput {
  const scoped = input.allowedBranchIds !== undefined && input.allowedYardIds !== undefined;
  // B-LEG-M01-10 (A1) — os dois filtros de OR (fiscal incompleto e busca) compõem-se por AND. Antes, os dois
  // spreads com a chave `OR` colidiam: quando havia busca, o OR da busca sobrescrevia o OR do missing_fiscal.
  const conditions: Prisma.YardWhereInput[] = [];
  if (scoped) {
    conditions.push({
      OR: [
        { id: { in: [...input.allowedYardIds!] } },
        { branch_id: { in: [...input.allowedBranchIds!] } },
      ],
    });
  }
  if (input.missingFiscal) {
    conditions.push({
      OR: [
        { document: null },
        { city_ibge_code: null },
        { bank_code: null },
        { bank_agency: null },
        { bank_account: null },
      ],
    });
  }
  if (input.missingComplete) {
    conditions.push({ OR: [
      { financial_account_id: null },
      { city_ibge_code: null }, { city_ibge_code: "" },
      { zip_code: null }, { zip_code: "" },
      { timezone: "" },
    ] });
  }
  if (input.search) {
    conditions.push({
      OR: [
        { name: { contains: input.search, mode: "insensitive" } },
        { address: { contains: input.search, mode: "insensitive" } },
      ],
    });
  }
  return {
    tenant_id: input.tenantId,
    ...(input.branchId !== undefined ? { branch_id: input.branchId } : {}),
    ...(input.active !== undefined ? { active: input.active } : {}),
    ...(conditions.length > 0 ? { AND: conditions } : {}),
  };
}

function mapYard(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly branch_id: string;
  readonly yard_group_id: string | null;
  readonly name: string;
  readonly address: string;
  readonly capacity_hint: number | null;
  readonly timezone: string;
  readonly active: boolean;
  readonly term_template: string;
  readonly police_station_id: string | null;
  readonly financial_account_id: string | null;
  readonly document: string | null;
  readonly legal_name: string | null;
  readonly trade_name: string | null;
  readonly city_ibge_code: string | null;
  readonly street: string | null;
  readonly address_number: string | null;
  readonly address_complement: string | null;
  readonly address_neighborhood: string | null;
  readonly address_city: string | null;
  readonly address_state: string | null;
  readonly zip_code: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly manager_name: string | null;
  readonly manager_document: string | null;
  readonly bank_code: string | null;
  readonly bank_agency: string | null;
  readonly bank_agency_digit: string | null;
  readonly bank_account: string | null;
  readonly bank_account_digit: string | null;
  readonly bank_account_type: string | null;
  readonly latitude: Prisma.Decimal | null;
  readonly longitude: Prisma.Decimal | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): Yard {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    branchId: record.branch_id,
    yardGroupId: record.yard_group_id ?? undefined,
    name: record.name,
    address: record.address,
    capacityHint: record.capacity_hint ?? undefined,
    timezone: record.timezone,
    active: record.active,
    termTemplate: record.term_template as Yard["termTemplate"],
    policeStationId: record.police_station_id ?? undefined,
    financialAccountId: record.financial_account_id ?? undefined,
    document: record.document ?? undefined,
    legalName: record.legal_name ?? undefined,
    tradeName: record.trade_name ?? undefined,
    cityIbgeCode: record.city_ibge_code ?? undefined,
    street: record.street ?? undefined,
    addressNumber: record.address_number ?? undefined,
    addressComplement: record.address_complement ?? undefined,
    addressNeighborhood: record.address_neighborhood ?? undefined,
    addressCity: record.address_city ?? undefined,
    addressState: record.address_state ?? undefined,
    zipCode: record.zip_code ?? undefined,
    phone: record.phone ?? undefined,
    email: record.email ?? undefined,
    managerName: record.manager_name ?? undefined,
    managerDocument: record.manager_document ?? undefined,
    bankCode: record.bank_code ?? undefined,
    bankAgency: record.bank_agency ?? undefined,
    bankAgencyDigit: record.bank_agency_digit ?? undefined,
    bankAccount: record.bank_account ?? undefined,
    bankAccountDigit: record.bank_account_digit ?? undefined,
    bankAccountType: record.bank_account_type ?? undefined,
    latitude: record.latitude === null ? undefined : Number(record.latitude),
    longitude: record.longitude === null ? undefined : Number(record.longitude),
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function mapArea(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly yard_id: string;
  readonly parent_id: string | null;
  readonly kind: string;
  readonly name: string;
  readonly covered: boolean;
  readonly vehicle_class: string;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): YardArea {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    yardId: record.yard_id,
    parentId: record.parent_id ?? undefined,
    kind: record.kind as YardAreaKind,
    name: record.name,
    covered: record.covered,
    vehicleClass: record.vehicle_class as VehicleClass,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function mapSpot(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly area_id: string;
  readonly code: string;
  readonly covered: boolean;
  readonly vehicle_class: string;
  readonly status: string;
  readonly current_process_id: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): YardSpot {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    areaId: record.area_id,
    code: record.code,
    covered: record.covered,
    vehicleClass: record.vehicle_class as VehicleClass,
    status: record.status as SpotStatus,
    currentProcessId: record.current_process_id ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// P2002 (unique) → 409 conforme a chave; P2003 (FK) → 400 com a referência inválida.
function translateYardError(error: unknown): unknown {
  if (isPrismaError(error, "P2002")) {
    const target = errorTarget(error);
    if (target.includes("code")) {
      return new YardError(409, "YARD_SPOT_CONFLICT", "duplicate_spot_code", "A spot with this code already exists in the area.");
    }
    if (target.includes("name") || target.includes("parent") || errorConstraintText(error).includes("yard_areas_parent_name_unique")) {
      return new YardError(409, "YARD_AREA_CONFLICT", "duplicate_area", "An area with this name already exists under the same parent.");
    }
    if (target.includes("current_process")) {
      return new YardError(409, "PROCESS_ALREADY_PARKED", "process_already_parked", "The process is already parked in another spot.");
    }
    return new YardError(409, "YARD_CONFLICT", "duplicate", "A record with this natural key already exists.");
  }
  if (isPrismaError(error, "P2003")) {
    const target = errorTarget(error);
    // B-LEG-M01-10 (achado 3) — a FK de delegacia e a de conta financeira vêm ANTES de "yard": com o adaptador do
    // driver, o nome da restrição vem ANINHADO em `meta.driverAdapterError.cause.constraint` (o `errorTarget` raso só
    // via `modelName: "Yard"`) e o ramo do pátio respondia razão e mensagem enganosas. Medido no Postgres 16.
    const constraint = errorConstraintText(error);
    if (constraint.includes("police_station")) {
      return new YardError(400, "YARD_INVALID", "invalid_police_station_reference", "The referenced police station does not exist for this tenant.");
    }
    if (constraint.includes("financial_account")) {
      return invalidFinancialAccountReference();
    }
    if (target.includes("branch")) {
      return new YardError(400, "YARD_INVALID", "invalid_branch_reference", "The referenced branch does not exist for this tenant.");
    }
    if (target.includes("yard")) {
      return new YardError(400, "YARD_INVALID", "invalid_yard_reference", "The referenced yard does not exist for this tenant.");
    }
    if (target.includes("parent")) {
      return new YardError(400, "YARD_INVALID", "invalid_parent", "The referenced parent area does not exist for this tenant.");
    }
    if (target.includes("area")) {
      return new YardError(400, "YARD_INVALID", "invalid_area_reference", "The referenced area does not exist for this tenant.");
    }
    return new YardError(400, "YARD_INVALID", "invalid_reference", "A referenced record does not exist for this tenant.");
  }
  return error;
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

// Detecção ampla da violação de UNIQUE no UPDATE de ocupação: Prisma mapeia pg 23505 → P2002 nas operações de
// modelo; se o adapter surgir com o código pg cru, capturamos 23505 / o nome do índice parcial também.
function isUniqueViolation(error: unknown): boolean {
  if (isPrismaError(error, "P2002")) return true;
  if (typeof error !== "object" || error === null) return false;
  const record = error as { readonly code?: unknown; readonly meta?: Record<string, unknown>; readonly message?: unknown };
  const haystack = `${String(record.code ?? "")} ${String(record.meta?.code ?? "")} ${String(record.meta?.message ?? "")} ${String(record.message ?? "")}`.toLowerCase();
  return haystack.includes("23505") || haystack.includes("yard_spots_tenant_current_process_key");
}

/** Texto inteiro do `meta` do erro do Prisma, inclusive o que vem aninhado do adaptador do driver. */
function errorConstraintText(error: unknown): string {
  const meta = (error as { readonly meta?: unknown }).meta ?? {};
  try {
    return JSON.stringify(meta).toLowerCase();
  } catch {
    return "";
  }
}

function errorTarget(error: unknown): string {
  const meta = (error as { readonly meta?: Record<string, unknown> }).meta ?? {};
  return Object.values(meta).map((value) => String(value)).join(" ").toLowerCase();
}

function compact<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
