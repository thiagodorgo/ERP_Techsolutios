import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { createLogger } from "../../infra/logging/logger.js";
import { EnvVaultKeyProvider, keyForVersion, type VaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import { openProviderCredential } from "./provider-connections.vault.js";
import { verifyStripeConnectionWebhook } from "./provider-webhook.verifier.js";

const logger = createLogger();
const uuidReference = /^patio:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;

export function hashProviderWebhookKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function createProviderWebhookRepository(
  client: PrismaClient,
  keys: VaultKeyProvider = new EnvVaultKeyProvider(env),
) {
  return {
    async findRoute(key: string) {
      return client.providerWebhookRoute.findFirst({
        where: { webhook_key_hash: hashProviderWebhookKey(key), revoked_at: null },
        select: { webhook_key_hash: true, tenant_id: true, connection_id: true },
      });
    },

    async record(route: { webhook_key_hash: string; tenant_id: string; connection_id: string }, raw: Buffer, signature?: string) {
      const { tenant_id: tenantId, connection_id: connectionId } = route;
      return withTenantRls(client, tenantId, async (tx) => {
        const live = await tx.providerWebhookRoute.findFirst({
          where: { ...route, revoked_at: null },
          select: { connection: { select: { provider: true, environment: true } } },
        });
        const connection = live?.connection;
        if (connection?.provider !== "stripe" ||
            (connection.environment !== "sandbox" && connection.environment !== "production")) return 404;

        const kind = "webhook_secret";
        const credential = await tx.providerConnectionCredential.findFirst({
          where: { tenant_id: tenantId, connection_id: connectionId, kind, revoked_at: null },
          select: { id: true, ciphertext: true, iv: true, auth_tag: true, key_version: true },
        });
        if (!credential) return 503;
        const key = keyForVersion(keys, credential.key_version);
        if (!key) return 503;
        const secret = openProviderCredential({
          ciphertext: Buffer.from(credential.ciphertext),
          iv: Buffer.from(credential.iv),
          authTag: Buffer.from(credential.auth_tag),
          keyVersion: credential.key_version,
        }, key, { tenantId, connectionId, kind, rowId: credential.id });
        const event = verifyStripeConnectionWebhook(raw, signature, secret.reveal(), connection.environment, new Date());
        if (!event) return 401;

        const intentId = uuidReference.exec(event.externalReference ?? "")?.[1];
        const ref = intentId ? await tx.impoundPaymentRef.findUnique({
          where: { intent_id: intentId },
          select: { tenant_id: true, intent_id: true, payment_connection_id: true, provider: true },
        }) : null;
        if (ref && ref.tenant_id !== tenantId) logger.warn("provider_webhook_foreign_reference");
        const matchingRef = ref?.tenant_id === tenantId ? ref : undefined;
        const matchingIntent = matchingRef ? await tx.impoundPaymentIntent.findFirst({
          where: { tenant_id: tenantId, id: matchingRef.intent_id },
          select: { id: true },
        }) : null;
        const intent = matchingIntent ? matchingRef : undefined;
        const crossConnection = intent !== undefined &&
          (intent.payment_connection_id !== connectionId || intent.provider !== "stripe");

        const inserted = await tx.providerWebhookEvent.createMany({
          data: {
            tenant_id: tenantId,
            connection_id: connectionId,
            provider_event_id: event.eventId,
            intent_id: intent?.intent_id,
            outcome: crossConnection ? "rejected" : intent ? "accepted" : "unmatched",
            reject_reason: crossConnection ? "cross_connection_event" : null,
          },
          skipDuplicates: true,
        });
        if (crossConnection && inserted.count === 1) {
          await tx.auditLog.create({
            data: {
              tenant_id: tenantId,
              entity: "provider_connection",
              entity_id: connectionId,
              action: "provider_webhook.cross_connection_event",
              metadata: { connectionId, reason: "cross_connection_event" },
            },
          });
        }
        return 200;
      });
    },
  };
}
