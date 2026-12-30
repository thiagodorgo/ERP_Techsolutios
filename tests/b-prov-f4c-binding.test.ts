import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import { createProviderWebhookRepository, hashProviderWebhookKey, type ProviderWebhookSink } from "../src/modules/provider-connections/provider-webhook-prisma.repository.js";

test("F4c projeções globais fechadas e vínculos de T-F4C-04, T-F4C-05 e T-F4C-14", async (t) => {
  const tenantId = randomUUID();
  const foreignTenant = randomUUID();
  const connectionId = randomUUID();
  const otherConnection = randomUUID();
  const route = { tenant_id: tenantId, connection_id: connectionId };
  const routeKey = randomBytes(32).toString("hex");
  const hash = hashProviderWebhookKey(routeKey);
  const secret = randomBytes(32).toString("hex");
  const key = { key: randomBytes(32), version: 1 };
  const id = randomUUID();
  const credential = sealProviderCredential(secret, key, {
    tenantId, connectionId, kind: "webhook_secret", rowId: id,
  });
  const intentId = randomUUID();
  const ref = { tenant_id: tenantId, payment_connection_id: otherConnection };
  const events: unknown[] = [];
  const audits: unknown[] = [];
  const deliveries: Parameters<ProviderWebhookSink["deliver"]>[0][] = [];
  const recordedIds = new Set<string>();
  const notices: Array<{ id: string; tenant_id: string; origin: string; external_id: string; kind: string; envelope_ref: string; received_at: Date; consumed_at: Date | null }> = [];
  let mode: "OPEN" | "FROZEN_FOR_ROLLBACK" | undefined;
  let intentReads = 0;
  const tx = {
    $executeRaw: async (query: TemplateStringsArray, ...values: [string, string, string, string, string, string, Date]) => {
      if (query.join("").includes("INSERT INTO public.legacy_cutover_notices")) {
        const [tenant_id, id, origin, external_id, kind, envelope_ref, received_at] = values;
        notices.push({ id, tenant_id, origin, external_id, kind, envelope_ref, received_at, consumed_at: null });
      }
      return 1;
    },
    async $queryRaw(query: TemplateStringsArray, ...values: unknown[]) {
      const sql = query.join(" ");
      if (sql.includes("legacy_cutover_states")) {
        return mode ? [{ operational_mode: mode, phase: "AFTER_OPEN", t0: "2027-01-01T00:00:00Z" }] : [];
      }
      if (sql.includes("UPDATE public.legacy_cutover_notices")) {
        return notices.filter((notice) => !notice.consumed_at && (values[1] as string[]).includes(notice.id)).map((notice) => {
          notice.consumed_at = new Date();
          return { id: notice.id };
        });
      }
      if (sql.includes("consumed_at IS NULL")) return notices.filter((notice) => !notice.consumed_at);
      return notices.filter((notice) => notice.tenant_id === values[0] && notice.origin === values[1] && notice.external_id === values[2]);
    },
    providerWebhookRoute: {
      findFirst: async ({ where }: { where: object }) => {
        assert.deepEqual(where, {
          ...route, webhook_key_hash: hash, revoked_at: null, connection: { tenant: { status: "active" } },
        });
        return { connection: { provider: "stripe", environment: "sandbox" } };
      },
    },
    providerConnectionCredential: {
      findFirst: async () => ({
        id, ciphertext: credential.ciphertext, iv: credential.iv,
        auth_tag: credential.authTag, key_version: credential.keyVersion,
      }),
    },
    impoundPaymentRef: {
      findUnique: async ({ where, select }: { where: object; select: object }) => {
        assert.deepEqual(where, { intent_id: intentId });
        assert.deepEqual(select, { tenant_id: true, payment_connection_id: true });
        return ref;
      },
    },
    impoundPaymentIntent: {
      findFirst: async ({ where }: { where: object }) => {
        intentReads++;
        assert.deepEqual(where, { tenant_id: tenantId, id: intentId });
        return { id: intentId, provider: "stripe", payment_connection_id: ref.payment_connection_id };
      },
    },
    providerWebhookEvent: {
      createMany: async ({ data, skipDuplicates }: { data: { provider_event_id: string }; skipDuplicates: boolean }) => {
        assert.equal(skipDuplicates, true);
        if (recordedIds.has(data.provider_event_id)) return { count: 0 };
        recordedIds.add(data.provider_event_id);
        events.push(data);
        return { count: 1 };
      },
      async findFirst({ where }: { where: { tenant_id: string; id: string; outcome: string } }) {
        return events.find((raw) => {
          const row = raw as typeof where;
          return row.tenant_id === where.tenant_id && row.id === where.id && row.outcome === where.outcome;
        }) ?? null;
      },
    },
    auditLog: { create: async ({ data }: { data: object }) => { audits.push(data); } },
  };
  const client = {
    providerWebhookRoute: {
      findFirst: async ({ where, select }: { where: object; select: object }) => {
        assert.deepEqual(where, { webhook_key_hash: hash, revoked_at: null });
        assert.deepEqual(select, { tenant_id: true, connection_id: true });
        return route;
      },
    },
    $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
  };
  const store = createProviderWebhookRepository(client as unknown as PrismaClient, { current: () => key, previous: () => null }, {
    async deliver(event) { deliveries.push(event); },
  });
  const found = await store.findRoute(routeKey);
  assert.deepEqual(found, route);

  async function send(eventId: string) {
    const raw = Buffer.from(JSON.stringify({
      id: eventId, livemode: false, tenant_id: foreignTenant,
      data: { object: { metadata: { external_reference: `patio:${intentId}` } } },
    }));
    const now = Math.floor(Date.now() / 1000);
    const digest = createHmac("sha256", secret).update(`${now}.`).update(raw).digest("hex");
    assert.equal(await store.record(found, routeKey, raw, `t=${now},v1=${digest}`), 200);
  }

  await t.test("T-F4C-04 outra conexão local é rejeitada", async () => {
    await send("evt_Cross");
    assert.deepEqual(events[0], {
      ...route, provider_event_id: "evt_Cross", outcome: "rejected", intent_id: intentId,
      reject_reason: "cross_connection_event",
    });
    assert.equal(audits.length, 1);
    assert.deepEqual(deliveries, []);
  });
  await t.test("T-F4C-05/07 entrega o evento aceito com o vínculo da cobrança", async () => {
    ref.payment_connection_id = connectionId;
    const reads = intentReads;
    await send("evt_Local");
    assert.equal(intentReads, reads + 1);
    assert.deepEqual(events[1], {
      ...route, provider_event_id: "evt_Local", outcome: "accepted", intent_id: intentId, reject_reason: null,
    });
    assert.deepEqual(deliveries, [{ tenantId, connectionId, intentId, providerEventId: "evt_Local" }]);
  });

  await t.test("T-F4C-06 repetição da cobrança vinculada não entrega novamente", async () => {
    await send("evt_Local");
    assert.equal(events.length, 2);
    assert.deepEqual(deliveries, [{ tenantId, connectionId, intentId, providerEventId: "evt_Local" }]);
  });

  await t.test("T-F4C-14 mantém a referência alheia sem vínculo nem entrega", async () => {
    const reads = intentReads;
    const auditCount = audits.length;
    // A referência é a mesma em tudo salvo sua organização; a alegação do corpo também é a mesma.
    ref.tenant_id = foreignTenant;
    await send("evt_Foreign");
    assert.equal(intentReads, reads, "a referência alheia não abre leitura de intenção");
    assert.deepEqual(events[2], {
      ...route, provider_event_id: "evt_Foreign", outcome: "unmatched", intent_id: undefined, reject_reason: null,
    });
    assert.equal(audits.length, auditCount);
    assert.equal(deliveries.length, 1);
  });
  await t.test("CA-2912-04 · guarda pagamento fechado e aplica só uma vez após reabrir", async () => {
    ref.tenant_id = tenantId;
    mode = "FROZEN_FOR_ROLLBACK";
    const before = deliveries.length;
    await send("evt_Stored");
    assert.equal(deliveries.length, before);
    assert.equal(notices.length, 1);
    assert.equal(notices[0]?.consumed_at, null);
    await send("evt_Stored");
    assert.equal(notices.length, 1);
    mode = "OPEN";
    await send("evt_Stored");
    assert.equal(deliveries.length, before + 1);
    assert.equal(deliveries.at(-1)?.providerEventId, "evt_Stored");
    assert.ok(notices[0]?.consumed_at);
    await send("evt_Stored");
    assert.equal(deliveries.length, before + 1);
  });
});

test("J1-SEG-01 · devolver a proposta da chave preserva a anterior até confirmar cópia", async () => {
  const { ProviderStore } = await import("../src/modules/provider-connections/provider-store.js");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const connectionId = randomUUID();
  type RouteRow = {
    tenant_id: string; connection_id: string; webhook_key_hash: string; created_by: string;
    created_at: Date; revoked_at: Date | null; confirmation_id: string | null;
  };
  const old: RouteRow = {
    tenant_id: tenantId, connection_id: connectionId, webhook_key_hash: "0".repeat(64),
    created_by: userId, created_at: new Date(), revoked_at: null, confirmation_id: null,
  };
  const rows = [old];
  const audit: unknown[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [{ id: connectionId, kind: "payment", status: "active", provider: "stripe" }],
    user: { findFirst: async () => ({ id: userId }) },
    economicGroupMember: { findMany: async () => [] },
    providerWebhookRoute: {
      async create({ data }: { data: Partial<RouteRow> & Pick<RouteRow, "webhook_key_hash"> }) {
        rows.push({ ...old, created_at: new Date(), revoked_at: null, confirmation_id: null, ...data });
      },
      async findFirst({ where }: { where: Partial<RouteRow> }) {
        return rows.find((row) => Object.entries(where).every(([key, value]) => row[key as keyof RouteRow] === value)) ?? null;
      },
      async updateMany({ where, data }: {
        where: Partial<Record<keyof RouteRow, unknown>>; data: Partial<RouteRow>;
      }) {
        const matches = rows.filter((row) => Object.entries(where).every(([key, value]) => {
          const actual = row[key as keyof RouteRow];
          if (value && typeof value === "object" && "not" in value) return actual !== value.not;
          return actual === value;
        }));
        matches.forEach((row) => Object.assign(row, data));
        return { count: matches.length };
      },
      async update({ where, data }: { where: Pick<RouteRow, "webhook_key_hash">; data: Partial<RouteRow> }) {
        const row = rows.find((value) => value.webhook_key_hash === where.webhook_key_hash);
        assert.ok(row);
        Object.assign(row, data);
      },
    },
    auditLog: { create: async ({ data }: { data: unknown }) => { audit.push(data); } },
  };
  const client = { $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx) };
  const manager = new ProviderStore(client as unknown as PrismaClient, {
    tenantId, userId, roles: ["tenant_admin"], permissions: ["provider_connections:manage"],
  });
  const lost = await manager.rotateWebhookKey(connectionId);
  assert.equal(old.revoked_at, null, "resposta perdida conserva a chave anterior");
  const replacement = await manager.rotateWebhookKey(connectionId);
  assert.equal(old.revoked_at, null);
  assert.equal(rows.filter((row) => row.revoked_at === null).length, 1);
  assert.equal(audit.length, 0);
  await assert.rejects(manager.confirmWebhookKey(connectionId, lost.confirmationId), { status: 409 });
  const otherManager = new ProviderStore(client as unknown as PrismaClient, {
    tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["provider_connections:manage"],
  });
  await assert.rejects(otherManager.confirmWebhookKey(connectionId, replacement.confirmationId), { status: 409 });
  assert.equal(old.revoked_at, null);
  await manager.confirmWebhookKey(connectionId, replacement.confirmationId);
  assert.ok(old.revoked_at instanceof Date);
  assert.deepEqual(rows.filter((row) => row.revoked_at === null).map((row) => row.webhook_key_hash),
    [hashProviderWebhookKey(replacement.webhookKey)]);
  await manager.confirmWebhookKey(connectionId, replacement.confirmationId);
  assert.equal(audit.length, 1);
  assert.equal(JSON.stringify({ rows, audit }).includes(replacement.webhookKey), false);
  const active = rows.find((row) => row.confirmation_id === replacement.confirmationId);
  assert.ok(active);
  active.created_at = new Date(0);
  const beforeExpiredReplay = structuredClone({ rows, audit });
  await assert.rejects(manager.confirmWebhookKey(connectionId, replacement.confirmationId), {
    status: 409,
    code: "webhook_key_confirmation_expired",
  });
  assert.deepEqual({ rows, audit }, beforeExpiredReplay);
  const expired = await manager.rotateWebhookKey(connectionId);
  const pending = rows.find((row) => row.confirmation_id === expired.confirmationId);
  assert.ok(pending);
  pending.created_at = new Date(0);
  await assert.rejects(manager.confirmWebhookKey(connectionId, expired.confirmationId), { status: 409 });
  assert.deepEqual(rows.filter((row) => row.revoked_at === null).map((row) => row.webhook_key_hash),
    [hashProviderWebhookKey(replacement.webhookKey)]);
});
