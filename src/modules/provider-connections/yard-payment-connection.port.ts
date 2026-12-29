import type { Prisma, PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import type { ImpoundPaymentIntent, PaymentConnectionPort, PaymentConnectionResolution } from "../impound-payments/impound-payment.types.js";
import { EnvVaultKeyProvider, type VaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import { isProviderAdapterAvailable, providerCatalog } from "./provider-connections.catalog.js";
import { createPrismaProviderResolverReader, readPrismaPaymentApiToken } from "./provider-resolver-prisma.reader.js";
import { ProviderResolutionError, resolveProviderForYard } from "./provider-resolver.js";

export class YardPaymentConnectionPort implements PaymentConnectionPort {
  constructor(
    private readonly client: PrismaClient,
    private readonly keys: VaultKeyProvider = new EnvVaultKeyProvider(env),
  ) {}

  resolve(tenantId: string, yardId?: string): Promise<PaymentConnectionResolution> {
    return withTenantRls(this.client, tenantId, (tx) => this.resolveInTransaction(tx, tenantId, yardId), {
      isolationLevel: "RepeatableRead",
    });
  }

  async readRecordedStripeConnection({ tenantId, provider, account }: Pick<ImpoundPaymentIntent, "tenantId" | "provider" | "account">) {
    if (provider !== "stripe" || account.scope !== "organization") return undefined;

    const environment = env.NODE_ENV === "production" ? "production" : "sandbox";
    const connectionId = account.connectionId;
    return withTenantRls(this.client, tenantId, async (tx) => {
      const connection = await tx.providerConnection.findFirst({
        where: {
          tenant_id: tenantId, id: connectionId, provider, kind: "payment", environment,
          status: { in: ["active", "retired"] },
        },
        select: { id: true },
      });
      if (!connection) return undefined;

      const apiToken = await readPrismaPaymentApiToken(tx, this.keys, tenantId, connectionId);
      return apiToken ? { environment, apiToken } as const : undefined;
    }, { isolationLevel: "RepeatableRead" });
  }

  async resolveInTransaction(
    tx: Prisma.TransactionClient,
    tenantId: string,
    yardId?: string,
  ): Promise<PaymentConnectionResolution> {
    const input = {
      tenantId,
      yardId: yardId ?? null,
      kind: "payment",
      environment: env.NODE_ENV === "production" ? "production" : "sandbox",
    } as const;
    try {
      const resolved = await resolveProviderForYard(
        createPrismaProviderResolverReader(tx, this.keys, input), input,
        (provider) => provider === "stripe" && isProviderAdapterAvailable(provider),
      );
      return {
        ok: true,
        account: { scope: "organization", ownerTenantId: tenantId, connectionId: resolved.connectionId },
        provider: resolved.provider,
        source: resolved.source,
        methods: providerCatalog.stripe.supportedMethods,
      };
    } catch (error) {
      if (error instanceof ProviderResolutionError) return { ok: false, reason: error.code };
      throw error;
    }
  }
}
