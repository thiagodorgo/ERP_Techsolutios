import { env } from "../../config/env.js";
import type { FinancialYardAccess } from "../financial-entries/financial-entry.repository.js";
import {
  createMemoryFinancialPeriodCloseStore,
  type CloseEvaluator,
  type CloseMeta,
  type FinancialPeriodCloseStore,
  type ReopenEvaluator,
} from "./financial-period-close.repository.js";
import { computeSnapshotBody, deriveChecklist } from "./financial-period-close.snapshot.js";
import type {
  Checklist,
  FinancialPeriodClose,
  FinancialPeriodCloseActorContext,
  ListFinancialPeriodCloseResult,
  StoredSnapshot,
} from "./financial-period-close.types.js";
import { FinancialPeriodCloseError } from "./financial-period-close.types.js";
import { parseForce, parseLimit, parseOffset, parsePeriod, parseReason } from "./financial-period-close.validators.js";

type RawRecord = Record<string, unknown>;

type CloseResult = { readonly record: FinancialPeriodClose; readonly meta: CloseMeta };
type PeriodStatusResult = { readonly record?: FinancialPeriodClose; readonly period: string; readonly checklist: Checklist | null };

export class FinancialPeriodCloseService {
  constructor(private readonly store: FinancialPeriodCloseStore, private readonly yardAccess?: FinancialYardAccess) {}

  async list(actor: FinancialPeriodCloseActorContext, query: RawRecord): Promise<ListFinancialPeriodCloseResult> {
    const limit = parseLimit(query.limit);
    const offset = parseOffset(query.offset);
    const { items, total } = await this.store.list(actor.tenantId, { limit, offset });
    // B-SEG-FINANCEIRO-PATIO (§4.5-3) — a situação (aberto/fechado) continua para todos; o retrato e o
    // histórico (snapshot) só vão a quem vê a organização inteira.
    const masked = (await this.isOrganizationWide(actor)) ? items : items.map((record) => this.maskPeriod(record));
    return { items: masked, total, limit, offset };
  }

  // GET status — devolve a linha (status/snapshot CONGELADO) + um checklist AO VIVO das linhas atuais da
  // competência (pré-visualização informativa de pendências, mesmo depois de fechado).
  async get(actor: FinancialPeriodCloseActorContext, periodParam: string): Promise<PeriodStatusResult> {
    const period = parsePeriod(periodParam);
    const organizationWide = await this.isOrganizationWide(actor);
    if (!organizationWide) {
      // B-SEG-FINANCEIRO-PATIO (§4.5-3) — restrito: só a situação; retrato, histórico e pendências vêm nulos.
      const record = await this.store.find(actor.tenantId, period);
      return { record: record ? this.maskPeriod(record) : undefined, period, checklist: null };
    }
    const [record, { titles, entries }] = await Promise.all([
      this.store.find(actor.tenantId, period),
      this.store.loadCompetencia(actor.tenantId, period),
    ]);
    return { record, period, checklist: deriveChecklist(titles, entries) };
  }

  // CLOSE — fluxo ATÔMICO (§3.3). Já fechado → 409 period_already_closed; closing → 409 period_closing_in_progress;
  // pendência BLOQUEANTE (in_dispute) sem force → 422 pending_items_block_close (nada gravado). force ignora só o
  // gate bloqueante, mas EXIGE reason (e/ataque) e carimba forced/forcedReason no snapshot + os ids das disputas
  // sobrepostas na auditoria (server-side). O flip open→closed (ou reopened→closed) grava snapshot no MESMO write.
  async close(actor: FinancialPeriodCloseActorContext, periodParam: string, body: RawRecord): Promise<CloseResult> {
    await this.assertOrganizationWide(actor); // fechar o mes
    const period = parsePeriod(periodParam);
    const force = parseForce(body.force);
    const reason = force ? parseReason(body.reason) : null;
    const now = new Date();

    const evaluate: CloseEvaluator = ({ existing, titles, entries }) => {
      if (existing?.status === "closed") {
        throw periodAlreadyClosedError(period);
      }
      if (existing?.status === "closing") {
        throw periodClosingInProgressError(period);
      }
      const checklist = deriveChecklist(titles, entries);
      if (checklist.blocking.inDisputeTitles > 0 && !force) {
        throw pendingItemsBlockCloseError(period, checklist);
      }
      // pós-análise L-2: `forced` só é verdade quando um gate bloqueante REALMENTE foi sobreposto (força + havia
      // disputa). force:true numa competência sem pendência bloqueante não polui a forense com "fechamento forçado".
      const overrode = force && checklist.blocking.inDisputeTitles > 0;
      const snapshotBody = computeSnapshotBody(titles, entries, {
        period,
        computedAt: now.toISOString(),
        closedBy: actor.userId ?? null,
        forced: overrode,
        forcedReason: overrode ? reason : null,
      });
      const history = existing?.snapshot?.history ?? [];
      const snapshot: StoredSnapshot = { latest: snapshotBody, history: [...history, snapshotBody] };
      return {
        write: { status: "closed", closedAt: now, closedBy: actor.userId, snapshot },
        meta: { overriddenDisputeTitleIds: overrode ? [...checklist.blocking.inDisputeTitleIds] : [], forced: overrode },
      };
    };

    return this.store.close(actor.tenantId, period, evaluate);
  }

  // REOPEN — reason OBRIGATÓRIO (RN-FIN-009) validado ANTES (400 reason_required precede o 422). Linha
  // inexistente OU status ≠ closed → 422 period_not_closed. closed→reopened (isPeriodClosed volta a false).
  async reopen(actor: FinancialPeriodCloseActorContext, periodParam: string, body: RawRecord): Promise<FinancialPeriodClose> {
    await this.assertOrganizationWide(actor); // reabrir o mes
    const period = parsePeriod(periodParam);
    const reason = parseReason(body.reason);
    const now = new Date();

    const evaluate: ReopenEvaluator = ({ existing }) => {
      if (!existing || existing.status !== "closed") {
        throw periodNotClosedError(period);
      }
      return { status: "reopened", reopenedAt: now, reopenedBy: actor.userId, reopenReason: reason };
    };

    return this.store.reopen(actor.tenantId, period, evaluate);
  }

  // B-SEG-FINANCEIRO-PATIO (§4.5-3) — fechar/reabrir o mês vale para todos os pátios: só quem vê a organização.
  private async assertOrganizationWide(actor: FinancialPeriodCloseActorContext): Promise<void> {
    if (!(await this.isOrganizationWide(actor))) throw organizationScopeRequiredError();
  }

  private async isOrganizationWide(actor: FinancialPeriodCloseActorContext): Promise<boolean> {
    if (this.yardAccess === undefined) return true; // memória não recorta
    return (await this.yardAccess.resolveScope(actor)).organizationWide;
  }

  // Retrato e histórico (snapshot) saem nulos para o restrito, mantendo a situação (status) da linha.
  private maskPeriod(record: FinancialPeriodClose): FinancialPeriodClose {
    return { ...record, snapshot: undefined };
  }
}

function organizationScopeRequiredError(): FinancialPeriodCloseError {
  return new FinancialPeriodCloseError(
    403,
    "FINANCIAL_PERIOD_FORBIDDEN",
    "organization_scope_required",
    "Closing or reopening a financial period requires organization-wide access.",
  );
}

function periodAlreadyClosedError(period: string): FinancialPeriodCloseError {
  return new FinancialPeriodCloseError(409, "FINANCIAL_PERIOD_CONFLICT", "period_already_closed", `The financial period ${period} is already closed.`);
}

function periodClosingInProgressError(period: string): FinancialPeriodCloseError {
  return new FinancialPeriodCloseError(409, "FINANCIAL_PERIOD_CONFLICT", "period_closing_in_progress", `The financial period ${period} is being closed.`);
}

function pendingItemsBlockCloseError(period: string, checklist: Checklist): FinancialPeriodCloseError {
  return new FinancialPeriodCloseError(
    422,
    "FINANCIAL_PERIOD_UNPROCESSABLE",
    "pending_items_block_close",
    `The financial period ${period} has blocking pending items (titles in dispute). Use force to override.`,
    {
      pending: {
        blocking: { inDisputeTitles: checklist.blocking.inDisputeTitles },
        informational: {
          unpaidTitles: checklist.informational.unpaidTitles,
          unreconciledEntries: checklist.informational.unreconciledEntries,
        },
      },
    },
  );
}

function periodNotClosedError(period: string): FinancialPeriodCloseError {
  return new FinancialPeriodCloseError(422, "FINANCIAL_PERIOD_UNPROCESSABLE", "period_not_closed", `The financial period ${period} is not closed.`);
}

let defaultServicePromise: Promise<FinancialPeriodCloseService> | undefined;

export function createMemoryFinancialPeriodCloseService(): FinancialPeriodCloseService {
  return new FinancialPeriodCloseService(createMemoryFinancialPeriodCloseStore());
}

export async function createDefaultFinancialPeriodCloseService(): Promise<FinancialPeriodCloseService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFinancialPeriodCloseService();
  }
  defaultServicePromise ??= createPrismaFinancialPeriodCloseService();
  return defaultServicePromise;
}

// O singleton InMemory de fechamento (compartilhado com o guard) é limpo por resetFinancialTitleRuntimeForTests;
// aqui só zeramos o cache do service Prisma. O harness de testes chama os três resets financeiros.
export function resetFinancialPeriodCloseRuntimeForTests(): void {
  defaultServicePromise = undefined;
}

async function createPrismaFinancialPeriodCloseService(): Promise<FinancialPeriodCloseService> {
  const [{ createPrismaFinancialPeriodCloseStore }, { RlsPrismaFinancialYardAccess }, { prisma }] = await Promise.all([
    import("./financial-period-close-prisma.repository.js"),
    import("../financial-entries/financial-entry-prisma.repository.js"),
    import("../../database/prisma.js"),
  ]);
  return new FinancialPeriodCloseService(await createPrismaFinancialPeriodCloseStore(), new RlsPrismaFinancialYardAccess(prisma));
}
