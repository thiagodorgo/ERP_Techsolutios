import { createHash, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { createLogger } from "../../infra/logging/logger.js";
import {
  createPrismaCutoverNoticeMailbox, receivePrismaCutoverNotice,
} from "../legacy-import/cutover-notice-mailbox.prisma.js";
import { blocksSettlement, readCutoverPolicy } from "../legacy-import/cutover-write-gate.js";
import { EnvVaultKeyProvider, keyForVersion, type VaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import { openProviderCredential } from "./provider-connections.vault.js";
import { verifyStripeConnectionWebhook } from "./provider-webhook.verifier.js";

const logger = createLogger();
const uuidReference = /^patio:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;

export function hashProviderWebhookKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

type WebhookRoute = { tenant_id: string; connection_id: string };

export interface ProviderWebhookSink {
  deliver(event: {
    tenantId: string;
    connectionId: string;
    intentId: string;
    providerEventId: string;
    kind?: string;
  }, tx: Prisma.TransactionClient): Promise<void>;
}

const connectionEnvelopePrefix = "connection_";

function consumePaymentNotices(client: PrismaClient, tenantId: string, sink: ProviderWebhookSink) {
  return createPrismaCutoverNoticeMailbox(client).consume(tenantId, async (tx, notice) => {
    const envelope = await tx.providerWebhookEvent.findFirst({
      where: { tenant_id: tenantId, id: notice.envelopeRef.slice(connectionEnvelopePrefix.length), outcome: "accepted" },
      select: { connection_id: true, intent_id: true, provider_event_id: true },
    });
    if (!envelope?.intent_id) throw new Error("cutover_notice_envelope_unavailable");
    await sink.deliver({
      tenantId, connectionId: envelope.connection_id, intentId: envelope.intent_id, providerEventId: envelope.provider_event_id,
    }, tx);
  }, (notice) => notice.origin === "stripe" && notice.kind === "payment" &&
    notice.envelopeRef.startsWith(connectionEnvelopePrefix));
}

function findLiveConnection(tx: Prisma.TransactionClient, route: WebhookRoute, key: string) {
  return tx.providerWebhookRoute.findFirst({
    where: {
      tenant_id: route.tenant_id,
      connection_id: route.connection_id,
      webhook_key_hash: hashProviderWebhookKey(key),
      revoked_at: null,
      connection: { tenant: { status: "active" } },
    },
    select: { connection: { select: { provider: true, environment: true } } },
  });
}

export function createProviderWebhookRepository(
  client: PrismaClient,
  keys: VaultKeyProvider = new EnvVaultKeyProvider(env),
  sink?: ProviderWebhookSink,
) {
  return {
    async findRoute(key: string) {
      const route = await client.providerWebhookRoute.findFirst({
        where: { webhook_key_hash: hashProviderWebhookKey(key), revoked_at: null },
        select: { tenant_id: true, connection_id: true },
      });
      if (!route) return null;
      const live = await withTenantRls(client, route.tenant_id, (tx) => findLiveConnection(tx, route, key));
      return live ? route : null;
    },

    async consumePending(tenantId: string) {
      if (!sink) return;
      return consumePaymentNotices(client, tenantId, sink);
    },

    async record(route: WebhookRoute, routeKey: string, raw: Buffer, signature?: string) {
      const { tenant_id: tenantId, connection_id: connectionId } = route;
      const result = await withTenantRls(client, tenantId, async (tx) => {
        const live = await findLiveConnection(tx, route, routeKey);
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
          select: { tenant_id: true, payment_connection_id: true },
        }) : null;
        if (ref && ref.tenant_id !== tenantId) logger.warn("provider_webhook_foreign_reference");
        const matchingRef = ref?.tenant_id === tenantId ? ref : undefined;
        const matchingIntent = matchingRef ? await tx.impoundPaymentIntent.findFirst({
          where: { tenant_id: tenantId, id: intentId },
          select: { id: true, provider: true, payment_connection_id: true },
        }) : null;
        const intent = matchingIntent ?? undefined;
        const crossConnection = intent !== undefined &&
          (matchingRef?.payment_connection_id !== connectionId || intent.payment_connection_id !== connectionId || intent.provider !== "stripe");

        const policy = intent && !crossConnection ? await readCutoverPolicy(tx, tenantId, "shared") : null;
        const open = policy?.operational_mode === "OPEN" && policy.phase === "AFTER_OPEN";
        const mailbox = open || blocksSettlement(policy);
        const envelopeId = mailbox ? randomUUID() : undefined;
        const inserted = await tx.providerWebhookEvent.createMany({
          data: {
            ...(envelopeId ? { id: envelopeId } : {}),
            tenant_id: tenantId,
            connection_id: connectionId,
            provider_event_id: event.eventId,
            intent_id: intent?.id,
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
        if (envelopeId && inserted.count === 1) {
          const receipt = await receivePrismaCutoverNotice(tx, {
            tenantId, origin: "stripe", kind: "payment",
            externalId: createHash("sha256").update(JSON.stringify([connectionId, event.eventId])).digest("hex"),
            envelopeRef: connectionEnvelopePrefix + envelopeId,
          }, new Date());
          if (receipt.status === "rejected") throw new Error("cutover_notice_rejected");
        } else if (sink && !mailbox && intent && !crossConnection && inserted.count === 1) {
          await sink.deliver({ tenantId, connectionId, intentId: intent.id, providerEventId: event.eventId }, tx);
        }
        return open ? "consume" : 200;
      }, { isolationLevel: "ReadCommitted" });
      if (result !== "consume") return result;
      if (sink) await consumePaymentNotices(client, tenantId, sink);
      return 200;
    },
  };
}
