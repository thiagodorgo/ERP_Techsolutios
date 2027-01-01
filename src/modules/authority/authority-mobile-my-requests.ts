import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  createPrismaPortalAccessLogRepository,
  ipHash,
  sessionRateKey,
  type PortalAccessLogRepository,
} from "../portal-shared/index.js";
import { decryptPortalSessionToken, encryptPortalSessionToken } from "../portal-shared/portal-session.js";
import type { InMemoryWorkOrderRepository } from "../work-orders/work-order.repository.js";
import { getMemoryWorkOrderRepositoryForTests } from "../work-orders/work-order.service.js";
import { getMemoryAuthorityCredentialRepository } from "./authority-credential.repository.js";
import type { AuthorityMobilePrincipal } from "./authority-mobile-auth.js";
import { AUTHORITY_MOBILE_SESSION_TTL_SECONDS } from "./authority-mobile.session.js";
import { isRemovalTextBlank } from "./authority-removal-text.js";
import { pendingFieldsOf } from "./authority-removal-queue.dto.js";
import { getMemoryAuthorityRemovalRepository, type InMemoryAuthorityRemovalRepository } from "./authority-removal.repository.js";
import { readRemovalPlate } from "./authority-removal.validators.js";

// "Meus pedidos" do app da autoridade: só os da credencial da sessão, na organização dela. Não reaproveita as filas do
// portal web, que enxergam a unidade inteira. A resposta nunca leva número de OS, pátio, unidade, organização, credencial nem
// id interno, e nada nela diz que outro órgão pediu o mesmo veículo.

export const MY_REQUESTS_PAGE_MAX = 50;

type RawFields = Readonly<Record<string, string>>;

export type MyRequestRow = {
  readonly id: string;
  readonly photoTargetRef: string;
  readonly clientActionId: string | null;
  readonly plate: string | null;
  readonly ownerName: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly address: string | null;
  readonly locationNote: string | null;
  readonly legalBasis: string | null;
  readonly hasCoordinates: boolean;
  readonly requestedAt: Date;
  // Do pedido que a empresa trata: o próprio, ou aquele a que ele foi juntado.
  readonly status: string;
  readonly workOrderId: string | null;
  readonly workOrderStatus: string | null;
  readonly written: RawFields | null; // o que a credencial escreveu no pedido
  readonly added: readonly RawFields[]; // o que a MESMA credencial mandou depois
  readonly cursorAt: string; // instante com microssegundos, para a paginação não pular nem repetir
};

export type MyRequestsQuery = AuthorityMobilePrincipal & {
  readonly requestId?: string;
  readonly before?: { readonly at: string; readonly id: string };
  readonly take: number;
};

export interface AuthorityMyRequestsRepository {
  findRows(query: MyRequestsQuery): Promise<readonly MyRequestRow[]>;
}

export class PrismaAuthorityMyRequestsRepository implements AuthorityMyRequestsRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  findRows(query: MyRequestsQuery): Promise<readonly MyRequestRow[]> {
    const { tenantId, credentialId } = query;
    return withTenantRls(this.prismaClient, tenantId, (tx) => tx.$queryRaw<MyRequestRow[]>`
      SELECT r.id, r.photo_target_ref AS "photoTargetRef", COALESCE(r.client_action_id, r.raw_input->>'clientActionId') AS "clientActionId", r.plate,
             r.owner_name AS "ownerName", COALESCE(r.vehicle_model, r.vehicle_detail->>'model') AS "vehicleModel",
             r.vehicle_color AS "vehicleColor", r.address, r.location_note AS "locationNote", r.legal_basis AS "legalBasis",
             (r.latitude IS NOT NULL AND r.longitude IS NOT NULL) AS "hasCoordinates", r.requested_at AS "requestedAt",
             p.status, p.work_order_id AS "workOrderId", o.status AS "workOrderStatus", r.raw_input->'fields' AS written,
             (SELECT COALESCE(jsonb_agg(e.item->'fields'), '[]'::jsonb) FROM jsonb_array_elements(r.joined_entries) AS e(item)
               WHERE e.item->>'credentialId' = ${credentialId}) AS added,
             to_char(r.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
        FROM authority_removal_requests r
        JOIN authority_removal_requests p ON p.tenant_id = r.tenant_id AND p.id = COALESCE(r.merged_into_id, r.id)
        LEFT JOIN work_orders o ON o.tenant_id = p.tenant_id AND o.id = p.work_order_id
       WHERE r.tenant_id = ${tenantId}::uuid
         AND r.credential_id = ${credentialId}::uuid
         AND (${query.requestId ?? null}::uuid IS NULL OR r.id = ${query.requestId ?? null}::uuid)
         AND (${query.before?.at ?? null}::timestamptz IS NULL
              OR (r.requested_at, r.id) < (${query.before?.at ?? null}::timestamptz, ${query.before?.id ?? null}::uuid))
       ORDER BY r.requested_at DESC, r.id DESC
       LIMIT ${query.take}`);
  }
}

export class InMemoryAuthorityMyRequestsRepository implements AuthorityMyRequestsRepository {
  constructor(
    private readonly removals: InMemoryAuthorityRemovalRepository,
    private readonly workOrders: InMemoryWorkOrderRepository,
  ) {}

  async findRows(query: MyRequestsQuery): Promise<readonly MyRequestRow[]> {
    const all = this.removals.readForTests().filter((row) => row.tenantId === query.tenantId);
    const mine = all
      .filter((row) => row.credentialId === query.credentialId && (query.requestId === undefined || row.id === query.requestId))
      .map((row) => ({ row, cursorAt: row.requestedAt.toISOString() }))
      .filter(({ row, cursorAt }) => !query.before || cursorAt < query.before.at || (cursorAt === query.before.at && row.id < query.before.id))
      .sort((a, b) => (a.cursorAt === b.cursorAt ? (a.row.id < b.row.id ? 1 : -1) : a.cursorAt < b.cursorAt ? 1 : -1))
      .slice(0, query.take);
    return Promise.all(mine.map(async ({ row, cursorAt }) => {
      const principal = all.find((other) => other.id === row.mergedIntoId) ?? row;
      const order = principal.workOrderId ? await this.workOrders.findById(query.tenantId, principal.workOrderId) : undefined;
      return {
        ...row,
        clientActionId: row.clientActionId ?? row.rawInput?.clientActionId ?? null,
        hasCoordinates: row.latitude !== null && row.longitude !== null,
        status: principal.status,
        workOrderId: principal.workOrderId,
        workOrderStatus: order?.status ?? null,
        written: row.rawInput?.fields ?? null,
        added: row.joinedEntries.filter((entry) => entry.credentialId === query.credentialId).map((entry) => entry.fields),
        cursorAt,
      };
    }));
  }
}

export type MyRequestSituation = "sent" | "received" | "closed";

export type MyRequestDto = {
  readonly client_action_id: string | null;
  readonly plate: string | null;
  readonly location_note: string | null;
  readonly legal_basis: string | null;
  readonly requested_at: string;
  readonly situation: MyRequestSituation;
  /** Só presente no pedido aceito pelo pátio que ainda espera o guincho chegar ao local. */
  readonly awaiting_tow?: true;
  readonly missing_fields: readonly string[];
};

// "Encerrado pelo pátio" é decisão do dono de 18/12; antes do aceite, "Enviado"; com a OS aberta ou concluída, "Recebido".
// Aceito e sem guincho no local: daí em diante a OS já está em atendimento ou concluída.
const AWAITING_TOW_STATUSES: ReadonlySet<string> = new Set(["open", "assigned", "accepted", "on_route"]);

function situationOf(row: MyRequestRow): MyRequestSituation {
  if (row.status === "CANCELLED" || row.workOrderStatus === "cancelled" || row.workOrderStatus === "rejected") return "closed";
  return row.workOrderId === null ? "sent" : "received";
}

export function toMyRequestDto(row: MyRequestRow): MyRequestDto {
  // O que a pessoa já mandou num segundo envio não aparece como falta, mesmo antes de a triagem levar às colunas.
  const later = (name: string): string | null => row.added.map((fields) => fields[name]).find((text) => !isRemovalTextBlank(text)) ?? null;
  const situation = situationOf(row);
  const awaitingTow = situation === "received" && AWAITING_TOW_STATUSES.has(row.workOrderStatus ?? "");
  const missing = situation !== "sent" ? [] : pendingFieldsOf({
    status: row.status,
    workOrderId: row.workOrderId,
    ownerName: isRemovalTextBlank(row.ownerName) ? later("ownerName") : row.ownerName,
    plate: isRemovalTextBlank(row.plate) ? readRemovalPlate(later("plate")) ?? null : row.plate,
    vehicleModel: isRemovalTextBlank(row.vehicleModel) ? later("vehicleModel") : row.vehicleModel,
    vehicleColor: isRemovalTextBlank(row.vehicleColor) ? later("vehicleColor") : row.vehicleColor,
    // Pátio e serviço são assunto da empresa: nunca aparecem como falta de quem pediu.
    yardReady: true,
    serviceReady: true,
    hasLocation: row.hasCoordinates || [row.address, row.locationNote, later("address"), later("freeText")].some((text) => !isRemovalTextBlank(text)),
  });
  return {
    client_action_id: row.clientActionId,
    plate: row.plate ?? row.written?.plate ?? null,
    location_note: row.locationNote ?? row.written?.address ?? row.written?.freeText ?? null,
    legal_basis: row.legalBasis ?? row.written?.legalBasis ?? null,
    requested_at: row.requestedAt.toISOString(),
    situation,
    ...(awaitingTow ? { awaiting_tow: true as const } : {}),
    missing_fields: missing,
  };
}

type MyRequestListItem = MyRequestDto & { readonly photo_target_ref: string };

export type MyRequestsResult =
  | { readonly kind: "ok"; readonly value: { readonly items: readonly MyRequestListItem[]; readonly next_cursor: string | null } }
  | { readonly kind: "invalid_cursor" }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" };

const CURSOR_AUDIENCE = "erp-authority-mobile-my-requests-cursor";
const CURSOR_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z)\|([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/;

async function readCursor(
  value: string,
  principal: AuthorityMobilePrincipal,
  secret: string,
): Promise<MyRequestsQuery["before"]> {
  try {
    const { tenantId, credentialId, position } = await decryptPortalSessionToken(value, { secret, audience: CURSOR_AUDIENCE });
    if (tenantId !== principal.tenantId || credentialId !== principal.credentialId || typeof position !== "string") return undefined;
    const match = CURSOR_RE.exec(position);
    return match && !Number.isNaN(Date.parse(match[1]!)) ? { at: match[1]!, id: match[2]! } : undefined;
  } catch {
    return undefined;
  }
}

function readLimit(value: unknown): number {
  const limit = typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(limit) ? Math.min(Math.max(limit, 1), MY_REQUESTS_PAGE_MAX) : MY_REQUESTS_PAGE_MAX;
}

export type AuthorityMyRequestsDeps = {
  readonly tenantId: string;
  readonly credentials: { findById(tenantId: string, id: string): Promise<{ readonly status: string } | undefined> };
  readonly requests: AuthorityMyRequestsRepository;
  readonly accessLog: PortalAccessLogRepository;
  readonly antiAbuse: AntiAbuse;
  readonly logSecret: string;
  readonly now?: () => number;
};

export class AuthorityMyRequestsService {
  constructor(private readonly deps: AuthorityMyRequestsDeps) {}

  // `principal` ausente = sessão inválida. A credencial é relida a cada pedido: suspensa, para de ler na hora.
  async list(input: {
    readonly principal: AuthorityMobilePrincipal | undefined;
    readonly limit?: unknown;
    readonly cursor?: unknown;
    readonly ip: string;
    readonly userAgent?: string;
  }): Promise<MyRequestsResult> {
    const principal = input.principal?.tenantId === this.deps.tenantId ? input.principal : undefined;
    const ip = ipHash(this.deps.logSecret, input.ip);
    const credKey = principal ? sessionRateKey(this.deps.logSecret, principal.credentialId) : undefined;
    const log = (outcome: "AUTHORIZED" | "SESSION_INVALID" | "RATE_LIMITED") =>
      this.deps.accessLog.append({
        tenantId: this.deps.tenantId, portal: "AUTHORITY", action: "QUEUE_LISTED", outcome, queryFingerprint: credKey, ipHash: ip,
        userAgent: input.userAgent?.slice(0, 200), occurredAt: new Date(),
      });

    if (this.deps.antiAbuse.checkReadRate(credKey ?? "anon", ip, this.deps.now?.() ?? Date.now()).limited) {
      if (principal) await log("RATE_LIMITED");
      return { kind: "rate_limited" };
    }
    const credential = principal && (await this.deps.credentials.findById(this.deps.tenantId, principal.credentialId));
    if (!principal || credential?.status !== "ACTIVE") {
      await log("SESSION_INVALID");
      return { kind: "session_invalid" };
    }

    const before = typeof input.cursor === "string" && input.cursor !== ""
      ? await readCursor(input.cursor, principal, this.deps.logSecret)
      : undefined;
    if (input.cursor !== undefined && input.cursor !== "" && !before) return { kind: "invalid_cursor" };
    const limit = readLimit(input.limit);
    const rows = await this.deps.requests.findRows({ ...principal, before, take: limit + 1 });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last
      ? await encryptPortalSessionToken(
        { tenantId: principal.tenantId, credentialId: principal.credentialId, position: `${last.cursorAt}|${last.id}` },
        { secret: this.deps.logSecret, audience: CURSOR_AUDIENCE, ttlSeconds: AUTHORITY_MOBILE_SESSION_TTL_SECONDS },
      )
      : null;
    await log("AUTHORIZED");
    return {
      kind: "ok",
      value: {
        items: page.map((row) => ({ ...toMyRequestDto(row), photo_target_ref: row.photoTargetRef })),
        next_cursor: nextCursor,
      },
    };
  }

  // O pedido recém-gravado, para a resposta do envio. Só o acha se for da própria credencial.
  async findOwn(principal: AuthorityMobilePrincipal, requestId: string): Promise<MyRequestDto | undefined> {
    if (principal.tenantId !== this.deps.tenantId) return undefined;
    const [row] = await this.deps.requests.findRows({ ...principal, requestId, take: 1 });
    return row && toMyRequestDto(row);
  }
}

let singleton: Promise<AuthorityMyRequestsService> | undefined;

export async function createDefaultAuthorityMyRequestsService(): Promise<AuthorityMyRequestsService> {
  singleton ??= (async () => {
    // Contagem de abuso própria: atualizar a lista nunca consome a cota de quem está pedindo remoção.
    const common = { tenantId: env.PORTAL_TENANT_ID, antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS), logSecret: env.PORTAL_LOG_SECRET };
    if (env.CORE_SAAS_PERSISTENCE === "prisma") {
      const { prisma } = await import("../../database/prisma.js");
      const { createPrismaAuthorityCredentialRepository } = await import("./authority-credential.repository.js");
      return new AuthorityMyRequestsService({
        ...common,
        credentials: await createPrismaAuthorityCredentialRepository(),
        requests: new PrismaAuthorityMyRequestsRepository(prisma),
        accessLog: await createPrismaPortalAccessLogRepository(),
      });
    }
    const workOrders = getMemoryWorkOrderRepositoryForTests();
    return new AuthorityMyRequestsService({
      ...common,
      credentials: getMemoryAuthorityCredentialRepository(),
      requests: new InMemoryAuthorityMyRequestsRepository(getMemoryAuthorityRemovalRepository(workOrders), workOrders),
      accessLog: new InMemoryPortalAccessLogRepository(),
    });
  })();
  return singleton;
}

export function resetAuthorityMyRequestsRuntimeForTests(): void {
  singleton = undefined;
}
