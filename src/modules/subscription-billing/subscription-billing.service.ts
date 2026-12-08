// B-ASS-02 — factories persistence-aware (padrão cloud-cost-allocation). Em memória (dev/teste);
// Prisma quando CORE_SAAS_PERSISTENCE=prisma (chega na F4).

import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { InMemoryPlansRepository, type PlansRepository } from "./plans/plans.repository.js";
import { PlansService } from "./plans/plans.service.js";
import {
  InMemorySubscriptionsRepository,
  type SubscriptionsRepository,
} from "./plans/subscriptions.repository.js";
import {
  SubscriptionsService,
  type SubscriptionTransactionRunner,
  type TenantLookup,
  type TenantRef,
} from "./plans/subscriptions.service.js";
import {
  type ModulesSyncTransactionRunner,
  RecordingTenantModulesWriter,
  type TenantModulesWriter,
} from "./plans/tenant-modules.sync.js";
import { RecordingPlatformAuditWriter } from "./plans/platform-audit.js";

export class InMemoryTenantLookup implements TenantLookup {
  private readonly tenants = new Map<string, TenantRef>();

  constructor(seed: readonly TenantRef[] = []) {
    for (const tenant of seed) {
      this.tenants.set(tenant.id, tenant);
    }
  }

  async getTenantById(id: string): Promise<TenantRef | null> {
    return this.tenants.get(id) ?? null;
  }

  upsert(tenant: TenantRef): void {
    this.tenants.set(tenant.id, tenant);
  }
}

const memoryPlans = new InMemoryPlansRepository();
const memorySubscriptions = new InMemorySubscriptionsRepository();
const memoryTenants = new InMemoryTenantLookup();
const memoryModulesWriter = new RecordingTenantModulesWriter();
const memoryPlatformAudit = new RecordingPlatformAuditWriter();

export function getMemoryPlansRepositoryForTests(): InMemoryPlansRepository {
  return memoryPlans;
}

export function getMemorySubscriptionsRepositoryForTests(): InMemorySubscriptionsRepository {
  return memorySubscriptions;
}

export function getMemoryTenantLookupForTests(): InMemoryTenantLookup {
  return memoryTenants;
}

export function getMemoryTenantModulesWriterForTests(): RecordingTenantModulesWriter {
  return memoryModulesWriter;
}

export function getMemoryPlatformAuditWriterForTests(): RecordingPlatformAuditWriter {
  return memoryPlatformAudit;
}

export function createMemoryPlansService(): PlansService {
  return new PlansService(memoryPlans, undefined, undefined, memoryPlatformAudit);
}

export function createMemorySubscriptionsService(): SubscriptionsService {
  return new SubscriptionsService(
    memorySubscriptions,
    memoryPlans,
    memoryTenants,
    memoryModulesWriter,
  );
}

let defaultPlansServicePromise: Promise<PlansService> | undefined;
let defaultSubscriptionsServicePromise: Promise<SubscriptionsService> | undefined;

export async function createDefaultPlansService(): Promise<PlansService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryPlansService();
  }

  defaultPlansServicePromise ??= createPrismaPlansService();
  return defaultPlansServicePromise;
}

export async function createDefaultSubscriptionsService(): Promise<SubscriptionsService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemorySubscriptionsService();
  }

  defaultSubscriptionsServicePromise ??= createPrismaSubscriptionsService();
  return defaultSubscriptionsServicePromise;
}

export function resetSubscriptionBillingRuntimeForTests(): void {
  defaultPlansServicePromise = undefined;
  defaultSubscriptionsServicePromise = undefined;
}

// B-GRAVE-ASS-ADDON-ATOMICO — as duas costuras de transação única do caminho Prisma. Ficam em
// funções próprias (e exportadas) para que o cenário de ordem de travas (T-LOCK-2) grave a abertura
// com o cliente do papel efêmero: a fábrica abaixo usa o `prisma` do singleton, que o gravador não vê.

/** Ato de assinatura (PUT/DELETE): uma transação por organização, sob o GUC de RLS dela. */
export function createSubscriptionTransactionRunner(
  prisma: PrismaClient,
): SubscriptionTransactionRunner {
  return (tenantId, work) => withTenantRls(prisma, tenantId, work);
}

/** Ressincronização de módulos de uma versão que entra hoje: N organizações, UM ato. */
export function createModulesSyncTransactionRunner(prisma: PrismaClient): ModulesSyncTransactionRunner {
  return (work) => prisma.$transaction(work);
}

async function createPrismaPlansService(): Promise<PlansService> {
  const [plansModule, subscriptionsModule, modulesWriterModule, synchronizerModule, trailModule] =
    await Promise.all([
      import("./plans/plans-prisma.repository.js"),
      import("./plans/subscriptions-prisma.repository.js"),
      import("./plans/tenant-modules.prisma.js"),
      import("./plans/tenant-modules.sync.js"),
      import("./platform-audit/bootstrap-trail-once.js"),
    ]);
  const { prisma } = await import("../../database/prisma.js");
  const plans = new plansModule.PrismaPlansRepository(prisma);
  const subscriptions = new subscriptionsModule.PrismaSubscriptionsRepository(prisma);
  const writer = new modulesWriterModule.PrismaTenantModulesWriter(prisma);
  return new PlansService(
    plans,
    undefined,
    new synchronizerModule.TenantModulesSynchronizer(
      subscriptions,
      plans,
      writer,
      createModulesSyncTransactionRunner(prisma),
    ),
    // B-ASS-05b: a trilha vai para platform_audit_logs, com o bootstrap gravado uma vez só no banco.
    new trailModule.BootstrapTrailOnceWriter(prisma),
  );
}

async function createPrismaSubscriptionsService(): Promise<SubscriptionsService> {
  const [subscriptionsModule, plansModule, tenantModule, modulesWriterModule] = await Promise.all([
    import("./plans/subscriptions-prisma.repository.js"),
    import("./plans/plans-prisma.repository.js"),
    import("./plans/tenant-lookup.prisma.js"),
    import("./plans/tenant-modules.prisma.js"),
  ]);
  const { prisma } = await import("../../database/prisma.js");

  return new SubscriptionsService(
    new subscriptionsModule.PrismaSubscriptionsRepository(prisma),
    new plansModule.PrismaPlansRepository(prisma),
    new tenantModule.PrismaTenantLookup(prisma),
    new modulesWriterModule.PrismaTenantModulesWriter(prisma),
    // o 5º parâmetro (`clock`) mantém o default; a costura entra como 6º argumento.
    undefined,
    createSubscriptionTransactionRunner(prisma),
  );
}
