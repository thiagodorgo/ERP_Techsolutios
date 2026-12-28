import { env } from "../../config/env.js";
import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import { resolveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { createDefaultTenantSettingService } from "../tenant-settings/tenant-setting.service.js";
import { TenantSettingError } from "../tenant-settings/tenant-setting.types.js";
import { CHANNEL_LABELS, STATUS_LABELS } from "../impound/impound.notifications.dto.js";
import { buildNotificationEdictDocument } from "./notification-edict.document.js";
import { InMemoryNotificationEdictRepository, PrismaNotificationEdictRepository, type NotificationEdictRepository } from "./notification-edict.repository.js";
import {
  NOTIFICATION_EDICT_KIND,
  type NotificationEdictDataset,
  type NotificationEdictFilters,
  type NotificationEdictItem,
  type NotificationEdictQuery,
  type NotificationEdictResult,
  type NotificationEdictRow,
  type NotificationEdictStatus,
} from "./notification-edict.types.js";
import { ReportError, type ReportActor } from "./report.types.js";
import { civilMonthRangeUtc } from "./report.validators.js";

// B-LEG-M13-05a — serviço do edital mensal (leitura PURA). O repositório entrega o conjunto FUNDIDO
// completo (vivo + histórico) JÁ ordenado; aqui acontece o allowlist e a paginação (slice), SEM repetir
// a máquina de exportação da guia financeira (o documento é síncrono — conjunto pequeno por contrato).
// No ERP, a janela da organização é usada pelo histórico e serve de fallback para notificações vivas
// sem fuso de entrada. O portal constrói a própria janela e reutiliza listFromQuery/documentFromQuery.

export type NotificationEdictTimezoneResolver = (tenantId: string) => Promise<string>;

export class NotificationEdictService {
  constructor(
    private readonly repository: NotificationEdictRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly resolveTimezone: NotificationEdictTimezoneResolver = resolveOrganizationTimezone,
  ) {}

  // ERP: lista JSON com a paginação do contrato sobre o conjunto fundido inteiro.
  async list(actor: ReportActor, filters: NotificationEdictFilters, pagination: { limit: number; offset: number }): Promise<NotificationEdictResult> {
    return this.listFromQuery(await this.query(actor, filters, pagination));
  }

  // ERP: documento de impressão. Default do DOCUMENTO = status DUE (mesmo conjunto que list(status=DUE)).
  async print(actor: ReportActor, filters: NotificationEdictFilters): Promise<Awaited<ReturnType<typeof buildNotificationEdictDocument>>> {
    const status: NotificationEdictStatus = filters.status ?? "DUE";
    const query = await this.query(actor, { ...filters, status }, { limit: 0, offset: 0 });
    return this.documentFromQuery(query);
  }

  // Portal reusa: query JÁ resolvida (unitIds + janela no fuso) → a MESMA paginação/allowlist.
  async listFromQuery(query: NotificationEdictQuery): Promise<NotificationEdictResult> {
    return paginateNotificationEdict(query, await this.repository.list(query));
  }

  async documentFromQuery(query: NotificationEdictQuery): Promise<Awaited<ReturnType<typeof buildNotificationEdictDocument>>> {
    const dataset = await this.repository.list(query);
    return buildNotificationEdictDocument({ items: dataset.rows.map(toNotificationEdictItem), total: dataset.total, month: query.month });
  }

  private async query(actor: ReportActor, filters: NotificationEdictFilters, pagination: { limit: number; offset: number }): Promise<NotificationEdictQuery> {
    const scope = await this.scope(actor);
    if (filters.branchId && !scope.organizationWide && !scope.branchIds.has(filters.branchId)) forbidden();
    if (filters.yardId && !scope.organizationWide && !scope.yardIds.has(filters.yardId)) forbidden();
    const timeZone = await this.resolveTimezone(actor.tenantId);
    const { from, toExclusive } = civilMonthRangeUtc(filters.month, timeZone);
    return {
      tenantId: actor.tenantId,
      month: filters.month,
      kind: NOTIFICATION_EDICT_KIND,
      from,
      toExclusive,
      useProcessTimezone: true,
      ...(filters.status ? { status: filters.status } : {}),
      ...applyEdictFilter(scope, filters),
      limit: pagination.limit,
      offset: pagination.offset,
    };
  }

  private scope(actor: ReportActor) {
    if (!this.accessScopes) {
      return Promise.resolve({ organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() });
    }
    return resolveActorAccessScope(this.accessScopes, actor);
  }
}

// B-GRV-TESTES-914 — o filtro do console (já conferido contra o escopo em `query`) passa a valer para os dois
// braços: com `yardId`, só aquele pátio; com `branchId`, só aquela filial (o contrato recusa os dois juntos; se
// vierem, vale o pátio, o mais estreito). Sem filtro, o escopo do ator, como antes.
export function applyEdictFilter(
  scope: { readonly organizationWide: boolean; readonly branchIds: ReadonlySet<string>; readonly yardIds: ReadonlySet<string> },
  filters: Pick<NotificationEdictFilters, "branchId" | "yardId">,
): Pick<NotificationEdictQuery, "allowedBranchIds" | "allowedYardIds"> {
  if (filters.yardId) return { allowedBranchIds: [], allowedYardIds: [filters.yardId] };
  if (filters.branchId) return { allowedBranchIds: [filters.branchId], allowedYardIds: [] };
  return scope.organizationWide ? {} : { allowedBranchIds: [...scope.branchIds], allowedYardIds: [...scope.yardIds] };
}

// Allowlist (11 colunas + rótulos): converte a linha interna fundida no DTO de superfície. NUNCA entra
// tenant_id, processId, CPF/CNPJ, renavam, endereço, storage key/token, arm, credor do arm interno.
export function toNotificationEdictItem(row: NotificationEdictRow): NotificationEdictItem {
  return {
    drv: row.drv,
    ownerName: row.ownerName,
    creditorName: row.creditorName,
    plate: row.plate,
    chassis: row.chassis,
    brand: row.brand,
    model: row.model,
    color: row.color,
    dueAt: row.dueAt,
    status: row.status,
    statusLabel: STATUS_LABELS[row.status],
    channel: row.channel,
    channelLabel: row.channel ? CHANNEL_LABELS[row.channel] : null,
  };
}

export function paginateNotificationEdict(query: NotificationEdictQuery, dataset: NotificationEdictDataset): NotificationEdictResult {
  return {
    items: dataset.rows.slice(query.offset, query.offset + query.limit).map(toNotificationEdictItem),
    total: dataset.total,
    month: query.month,
    limit: query.limit,
    offset: query.offset,
  };
}

// Mesmo padrão de legacy-archive: tenant setting organization.timezone; ausente ⇒ BUSINESS_TIMEZONE.
// Recebe só tenantId (usado também pelo PORTAL, sem um AuthenticatedActor completo).
export async function resolveOrganizationTimezone(tenantId: string): Promise<string> {
  const service = await createDefaultTenantSettingService();
  try {
    const setting = await service.get({ tenantId, userId: "", roles: [], permissions: [] }, "organization.timezone");
    return setting.value;
  } catch (error) {
    if (error instanceof TenantSettingError && error.statusCode === 404) return BUSINESS_TIMEZONE;
    throw error;
  }
}

const memoryRepository = new InMemoryNotificationEdictRepository();
let defaultServicePromise: Promise<NotificationEdictService> | undefined;

export function createMemoryNotificationEdictService(): NotificationEdictService {
  return new NotificationEdictService(memoryRepository);
}

export function getMemoryNotificationEdictRepositoryForTests(): InMemoryNotificationEdictRepository {
  return memoryRepository;
}

export function resetNotificationEdictRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

export async function createDefaultNotificationEdictService(): Promise<NotificationEdictService> {
  defaultServicePromise ??= env.CORE_SAAS_PERSISTENCE !== "prisma"
    ? Promise.resolve(createMemoryNotificationEdictService())
    : (async () => {
        const { prisma } = await import("../../database/prisma.js");
        return new NotificationEdictService(new PrismaNotificationEdictRepository(prisma), new RlsUserAccessScopeRepository(prisma));
      })();
  return defaultServicePromise;
}

function forbidden(): never {
  throw new ReportError(403, "FORBIDDEN", "scope_forbidden", "Acesso não permitido.");
}
