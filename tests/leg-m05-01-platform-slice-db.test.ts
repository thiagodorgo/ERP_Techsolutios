import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { Client } from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  parsePlatformPayoutShareActivateBody,
  parsePlatformPayoutShareContractApproveBody,
  parsePlatformPayoutShareVersionCreateBody,
} from "../src/modules/platform/platform-payout-share.controller.js";
import { createPlatformPayoutSharePrismaRepository } from "../src/modules/platform/platform-payout-share-prisma.repository.js";
import {
  activatePlatformPayoutShareVersion,
  approvePlatformPayoutShareContract,
  createPlatformPayoutShareVersion,
  getActivePlatformPayoutShare,
  listPlatformPayoutShareVersions,
} from "../src/modules/platform/platform-payout-share.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const rates = "platform_payout_share_rates";
const receipts = "platform_payout_share_action_receipts";
const activeIndex = `${rates}_one_active`;
const idempotencyKey = `${receipts}_idempotency_key`;

test("T-18DB: duas sessões respeitam a ACTIVE única e o recibo único por tipo de operação", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");

  const admin = createPrismaClient(connectionString);
  try {
    const role = await createEphemeralRole(admin, connectionString);
    const first = new Client({ connectionString });
    const second = new Client({ connectionString });
    const tenant = randomUUID();
    const otherTenant = randomUUID();
    const actor = randomUUID();
    const rateId = randomUUID();
    const secondRateId = randomUUID();
    const effectiveFrom = "2027-01-02T12:00:00.000Z";
    const actionKey = "mesma-chave-nos-tres-atos";
    try {
      // O runner descarta a base do job. As versões e os recibos da fixture têm histórico imutável.
      await admin.$executeRaw`
        INSERT INTO tenants (id, name, slug) VALUES
          (${tenant}::uuid, 'Fixture da fatia comercial', ${tenant}),
          (${otherTenant}::uuid, 'Outra fixture da fatia comercial', ${otherTenant})
      `;
      await first.connect();
      await second.connect();
      for (const client of [first, second]) {
        await client.query(`SET ROLE "${role.roleName}"`);
        await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
        const { rows } = await client.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
        assert.deepEqual(rows, [{ rolsuper: false, rolbypassrls: false }]);
      }

      const insertActive = (client: Client, id: string, tenantId: string, version: number) => client.query(`
        INSERT INTO platform_payout_share_rates
          (id, tenant_id, rate_percent, version, status, reason, effective_from, created_by, updated_by)
        VALUES ($1, $2, 0, $3, 'ACTIVE', 'Fixture de vigência', $4, $5, $5)
      `, [id, tenantId, version, effectiveFrom, actor]);

      // M-ACT-P muda só o predicado para DRAFT. A segunda inserção ACTIVE passa nessa mutação.
      await insertActive(first, rateId, tenant, 1);
      await assert.rejects(insertActive(second, secondRateId, tenant, 2), {
        code: "23505", constraint: activeIndex,
      });
      await second.query("SELECT set_config('app.current_tenant_id', $1, false)", [otherTenant]);
      await insertActive(second, secondRateId, otherTenant, 1);
      await second.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);

      const snapshots = {
        VERSION_CREATE: { status: "DRAFT", effective_from: null, contract_approved_at: null, contract_approval_present: false },
        CONTRACT_APPROVE: { status: "DRAFT", effective_from: null, contract_approved_at: effectiveFrom, contract_approval_present: true },
        ACTIVATE: { status: "ACTIVE", effective_from: effectiveFrom, contract_approved_at: effectiveFrom, contract_approval_present: true },
      };
      const httpStatuses = { VERSION_CREATE: 201, CONTRACT_APPROVE: 200, ACTIVATE: 200 };
      const insertReceipt = (client: Client, kind: keyof typeof snapshots) => client.query(`
        INSERT INTO platform_payout_share_action_receipts
          (tenant_id, actor_user_id, action_kind, client_action_id, request_fingerprint,
           result_rate_id, result_version, result_http_status, result_public_snapshot)
        VALUES ($1, $2, $3, $4, repeat('a', 64), $5, 1, $6, $7)
      `, [tenant, actor, kind, actionKey, rateId, httpStatuses[kind], {
        id: rateId, rate_percent: "0.000000", version: 1, updated_at: effectiveFrom, ...snapshots[kind],
      }]);

      await insertReceipt(first, "VERSION_CREATE");
      // M-RECEIPT-UQ troca a constraint por um índice não único nas mesmas quatro colunas.
      await assert.rejects(insertReceipt(second, "VERSION_CREATE"), { code: "23505", constraint: idempotencyKey });
      await insertReceipt(second, "CONTRACT_APPROVE");
      await insertReceipt(first, "ACTIVATE");

      const { rows: active } = await second.query(`
        SELECT id, version FROM platform_payout_share_rates WHERE tenant_id = $1 AND status = 'ACTIVE'
      `, [tenant]);
      assert.deepEqual(active, [{ id: rateId, version: 1 }]);
      const { rows: kinds } = await second.query(`
        SELECT action_kind, result_http_status FROM platform_payout_share_action_receipts
        WHERE tenant_id = $1 AND actor_user_id = $2 AND client_action_id = $3
        ORDER BY action_kind COLLATE "C"
      `, [tenant, actor, actionKey]);
      assert.deepEqual(kinds, [
        { action_kind: "ACTIVATE", result_http_status: 200 },
        { action_kind: "CONTRACT_APPROVE", result_http_status: 200 },
        { action_kind: "VERSION_CREATE", result_http_status: 201 },
      ]);

      await assert.rejects(second.query(`
        UPDATE platform_payout_share_action_receipts
        SET result_public_snapshot = jsonb_set(result_public_snapshot, '{version}', '999')
        WHERE tenant_id = $1 AND actor_user_id = $2 AND client_action_id = $3 AND action_kind = 'VERSION_CREATE'
      `, [tenant, actor, actionKey]), { code: "23514", message: "platform_payout_share_action_receipt_immutable" });
    } finally {
      await Promise.allSettled([first.end(), second.end()]);
      await role.drop();
    }
  } finally {
    await admin.$disconnect();
  }
});

test("T-18DB: catálogo final pelo nome e pela definição inteira", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");
  const db = new Client({ connectionString });
  const normalize = (definition: string) => definition.replace(/\s+/g, " ").trim();
  await db.connect();
  try {
    const { rows: indexes } = await db.query<{ name: string; definition: string }>(`
      SELECT indexname AS name, indexdef AS definition FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = $1 AND indexname IN ($2, $3)
    `, [rates, activeIndex, `${rates}_tenant_status_effective_idx`]);
    assert.deepEqual(Object.fromEntries(indexes.map(({ name, definition }) => [name, normalize(definition)])), {
      [activeIndex]: `CREATE UNIQUE INDEX ${activeIndex} ON public.${rates} USING btree (tenant_id) WHERE (status = 'ACTIVE'::text)`,
      [`${rates}_tenant_status_effective_idx`]: `CREATE INDEX ${rates}_tenant_status_effective_idx ON public.${rates} USING btree (tenant_id, status, effective_from)`,
    });

    const { rows: constraints } = await db.query<{ name: string; definition: string }>(`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = $1::regclass AND conname IN ($2, $3, $4)
    `, [`public.${receipts}`, idempotencyKey, `${receipts}_tenant_rate_fkey`, `${receipts}_snapshot_check`]);
    assert.deepEqual(Object.fromEntries(constraints.map(({ name, definition }) => [name, normalize(definition)])), {
      [idempotencyKey]: "UNIQUE (tenant_id, actor_user_id, action_kind, client_action_id)",
      [`${receipts}_tenant_rate_fkey`]: `FOREIGN KEY (tenant_id, result_rate_id) REFERENCES ${rates}(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT`,
      [`${receipts}_snapshot_check`]: "CHECK ((jsonb_typeof(result_public_snapshot) = 'object'::text))",
    });

    const { rows: columns } = await db.query(`
      SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'result_public_snapshot'
    `, [receipts]);
    assert.deepEqual(columns, [{
      column_name: "result_public_snapshot", data_type: "jsonb", is_nullable: "NO", column_default: null,
    }]);
    const { rows: triggers } = await db.query<{ name: string; enabled: string; definition: string }>(`
      SELECT tgname AS name, tgenabled AS enabled, pg_get_triggerdef(oid) AS definition FROM pg_trigger
      WHERE tgrelid IN ($1::regclass, $2::regclass) AND NOT tgisinternal
      ORDER BY tgname::text COLLATE "C"
    `, [`public.${rates}`, `public.${receipts}`]);
    assert.deepEqual(triggers.map((row) => ({ ...row, definition: normalize(row.definition) })), [receipts, rates].map((table) => ({
      name: `${table}_history_trigger`, enabled: "O",
      definition: `CREATE TRIGGER ${table}_history_trigger BEFORE DELETE OR UPDATE ON public.${table} FOR EACH ROW EXECUTE FUNCTION ${table}_guard_history()`,
    })));
  } finally {
    await db.end();
  }
});

test("T-18R / T-20 (VERSION_CREATE): recibo, auditoria e DRAFT persistem ou revertem juntos", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");

  const admin = createPrismaClient(connectionString);
  try {
    const role = await createEphemeralRole(admin, connectionString);
    try {
      const tenantId = randomUUID();
      const actorUserId = randomUUID();
      await admin.$executeRaw`
        INSERT INTO tenants (id, name, slug) VALUES (${tenantId}::uuid, 'Fixture de criação comercial', ${tenantId})
      `;
      await admin.$executeRaw`
        INSERT INTO users (id, tenant_id, name, email)
        VALUES (${actorUserId}::uuid, ${tenantId}::uuid, 'Operador de teste', ${`${actorUserId}@example.test`})
      `;

      const repository = createPlatformPayoutSharePrismaRepository(role.client);
      const context = { tenantId, actorUserId };
      const body = parsePlatformPayoutShareVersionCreateBody({
        rate_percent: "12.34", reason: "  Condição comercial inicial  ", client_action_id: "criar-versao",
      });
      const readState = () => withTenantRls(role.client, tenantId, async (tx) => ({
        versions: await tx.platformPayoutShareRate.findMany({ where: { tenant_id: tenantId }, orderBy: { version: "asc" } }),
        receipts: await tx.platformPayoutShareActionReceipt.findMany({
          where: { tenant_id: tenantId }, orderBy: [{ client_action_id: "asc" }, { action_kind: "asc" }],
        }),
        audits: await tx.auditLog.findMany({
          where: { tenant_id: tenantId, entity: "platform_payout_share_rate" }, orderBy: { id: "asc" },
        }),
      }));

      await t.test("T-18R: pedidos idênticos produzem um efeito; divergência preserva a criação", async () => {
        const [created, replay] = await Promise.all([
          createPlatformPayoutShareVersion(repository, context, body),
          createPlatformPayoutShareVersion(repository, context, { ...body }),
        ]);
        assert.deepEqual(replay, created);
        assert.deepEqual(created, {
          status: 201,
          data: {
            id: created.data.id,
            rate_percent: "12.340000",
            status: "DRAFT",
            version: 1,
            effective_from: null,
            contract_approved_at: null,
            contract_approval_present: false,
            updated_at: new Date(created.data.updated_at).toISOString(),
          },
        });

        const persisted = await readState();
        assert.equal(persisted.versions.length, 1);
        assert.equal(persisted.receipts.length, 1);
        assert.equal(persisted.audits.length, 1);
        const [version] = persisted.versions;
        assert.equal(version.id, created.data.id);
        assert.equal(version.rate_percent.toFixed(6), "12.340000");
        assert.equal(version.status, "DRAFT");
        assert.equal(version.version, 1);
        assert.equal(version.reason, "Condição comercial inicial");
        assert.equal(version.created_by, actorUserId);
        assert.equal(version.updated_by, actorUserId);
        assert.equal(version.contract_approved_at, null);
        assert.equal(version.contract_approved_by, null);
        assert.equal(version.effective_from, null);
        assert.equal(version.effective_to, null);
        assert.equal(version.updated_at.toISOString(), created.data.updated_at);

        const [savedReceipt] = persisted.receipts;
        assert.equal(savedReceipt.tenant_id, tenantId);
        assert.equal(savedReceipt.actor_user_id, actorUserId);
        assert.equal(savedReceipt.action_kind, "VERSION_CREATE");
        assert.equal(savedReceipt.client_action_id, body.client_action_id);
        assert.match(savedReceipt.request_fingerprint, /^[a-f0-9]{64}$/);
        assert.equal(savedReceipt.result_rate_id, version.id);
        assert.equal(savedReceipt.result_version, 1);
        assert.equal(savedReceipt.result_http_status, 201);
        assert.deepEqual(savedReceipt.result_public_snapshot, created.data);

        const [audit] = persisted.audits;
        assert.equal(audit.tenant_id, tenantId);
        assert.equal(audit.actor_user_id, actorUserId);
        assert.equal(audit.action, "payout_share_rate.create");
        assert.equal(audit.entity_id, version.id);
        assert.deepEqual(audit.metadata, {
          before: null,
          after: { rate_percent: "12.340000", status: "DRAFT", version: 1 },
          reason: "Condição comercial inicial",
          outcome: "success",
        });

        await assert.rejects(
          createPlatformPayoutShareVersion(repository, context, { ...body, reason: "Motivo divergente" }),
          { statusCode: 409, reason: "client_action_conflict" },
        );
        assert.deepEqual(await readState(), persisted);
      });

      for (const failAt of ["before-audit", "after-receipt"] as const) {
        await t.test(`T-20: rollback de DRAFT, auditoria e recibo (${failAt})`, async () => {
          const baseline = await readState();
          const writes: string[] = [];
          const injectedError = new Error(`Falha injetada: ${failAt}`);
          const failingClient = role.client.$extends({
            query: {
              platformPayoutShareRate: {
                async create({ args, query }) {
                  const version = await query(args);
                  writes.push("version");
                  return version;
                },
              },
              auditLog: {
                async create({ args, query }) {
                  if (failAt === "before-audit") throw injectedError;
                  const audit = await query(args);
                  writes.push("audit");
                  return audit;
                },
              },
              platformPayoutShareActionReceipt: {
                async create({ args, query }) {
                  await query(args);
                  writes.push("receipt");
                  throw injectedError;
                },
              },
            },
          });
          // A extensão preserva $transaction e os delegates usados pelo repositório.
          const failingRepository = createPlatformPayoutSharePrismaRepository(failingClient as unknown as PrismaClient);
          await assert.rejects(
            createPlatformPayoutShareVersion(failingRepository, context, { ...body, client_action_id: failAt }),
            (error) => error === injectedError,
          );
          assert.deepEqual(writes, failAt === "before-audit" ? ["version"] : ["version", "audit", "receipt"]);
          assert.deepEqual(await readState(), baseline);
        });
      }

      await t.test("T-18R / T-12D / CA-Y3-F2-REPLAY: cada ato preserva o status e corpo originais", async () => {
        const actionKey = "ciclo-completo";
        const createBody = { ...body, client_action_id: actionKey };
        const approval = parsePlatformPayoutShareContractApproveBody({
          approval_reference: "contrato de teste", reason: "Aprovar condição comercial", client_action_id: actionKey,
        });
        const activation = parsePlatformPayoutShareActivateBody({
          reason: "Ativar condição comercial", client_action_id: actionKey,
        });
        const draft = await createPlatformPayoutShareVersion(repository, context, createBody);
        const id = draft.data.id;
        const initial = await readState();
        await assert.rejects(activatePlatformPayoutShareVersion(repository, context, id, activation), {
          statusCode: 422, reason: "contract_approval_required",
        });
        assert.deepEqual(await readState(), initial);

        const approved = await approvePlatformPayoutShareContract(repository, context, id, approval);
        const [active, replay] = await Promise.all([
          activatePlatformPayoutShareVersion(repository, context, id, activation),
          activatePlatformPayoutShareVersion(repository, context, id, activation),
        ]);
        assert.equal(active.status, 200);
        assert.equal(active.data.status, "ACTIVE");
        assert.deepEqual(replay, active);
        const final = await readState();
        assert.deepEqual(await createPlatformPayoutShareVersion(repository, context, createBody), draft);
        assert.deepEqual(await approvePlatformPayoutShareContract(repository, context, id, approval), approved);
        assert.equal(draft.data.contract_approval_present, false);
        assert.equal(approved.data.contract_approval_present, true);
        assert.equal(approved.data.status, "DRAFT");
        assert.equal(approved.data.effective_from, null);
        assert.equal(active.data.contract_approved_at, approved.data.contract_approved_at);

        const receipts = final.receipts.filter((entry) => entry.client_action_id === actionKey);
        assert.deepEqual(Object.fromEntries(receipts.map((entry) => [
          entry.action_kind, { status: entry.result_http_status, data: entry.result_public_snapshot },
        ])), { VERSION_CREATE: draft, CONTRACT_APPROVE: approved, ACTIVATE: active });
        const version = final.versions.find((entry) => entry.id === id);
        assert.ok(version);
        assert.equal(version.contract_approved_by, actorUserId);
        assert.equal(version.reason, activation.reason);
        const snapshot = { rate_percent: "12.340000", version: version.version, status: "DRAFT" };
        const audits = final.audits.filter((entry) => entry.entity_id === id);
        assert.equal(audits.length, 3);
        assert.deepEqual(audits.find((entry) => entry.action === "payout_share_rate.contract_approve")?.metadata, {
          before: { ...snapshot, contract_approval_present: false },
          after: { ...snapshot, contract_approval_present: true },
          reason: approval.reason, outcome: "success",
        });
        assert.deepEqual(audits.find((entry) => entry.action === "payout_share_rate.activate")?.metadata, {
          before: snapshot, after: { ...snapshot, status: "ACTIVE" }, reason: activation.reason, outcome: "success",
        });

        await assert.rejects(approvePlatformPayoutShareContract(repository, context, id, {
          ...approval, approval_reference: "referência divergente",
        }), { statusCode: 409, reason: "client_action_conflict" });
        await assert.rejects(activatePlatformPayoutShareVersion(repository, context, id, {
          ...activation, reason: "motivo divergente",
        }), { statusCode: 409, reason: "client_action_conflict" });
        assert.deepEqual(await readState(), final);
      });

      await t.test("T-18 / T-20: troca fecha a vigência anterior e reverte falhas antes e depois da trilha", async () => {
        const initial = await createPlatformPayoutShareVersion(repository, context, {
          ...body, rate_percent: "0.000000", client_action_id: "versao-anterior",
        });
        await activatePlatformPayoutShareVersion(repository, context, initial.data.id, {
          reason: "Ativar versão anterior", client_action_id: "ativar-anterior",
        });
        const previous = (await readState()).versions.find((entry) => entry.id === initial.data.id);
        assert.ok(previous);
        assert.equal(previous.status, "ACTIVE");
        const zero = await createPlatformPayoutShareVersion(repository, context, {
          ...body, rate_percent: "0.000000", client_action_id: "zero",
        });
        const activation = parsePlatformPayoutShareActivateBody({ reason: "Desligar fatia", client_action_id: "ativar-zero" });
        const baseline = await readState();
        for (const failAt of ["after-archive", "after-audit"] as const) {
          const injectedError = new Error(failAt);
          const failingClient = role.client.$extends({
            query: {
              platformPayoutShareRate: {
                async updateMany({ args, query }) {
                  const result = await query(args);
                  assert.equal(result.count, 1);
                  if (failAt === "after-archive") throw injectedError;
                  return result;
                },
              },
              auditLog: {
                async create({ args, query }) {
                  await query(args);
                  throw injectedError;
                },
              },
            },
          });
          const failing = createPlatformPayoutSharePrismaRepository(failingClient as unknown as PrismaClient);
          await assert.rejects(activatePlatformPayoutShareVersion(failing, context, zero.data.id, activation),
            (error) => error === injectedError);
          assert.deepEqual(await readState(), baseline);
        }
        const changed = await activatePlatformPayoutShareVersion(repository, context, zero.data.id, activation);
        const versions = (await readState()).versions;
        assert.deepEqual(versions.filter((entry) => entry.status === "ACTIVE").map((entry) => entry.id), [zero.data.id]);
        const archived = versions.find((entry) => entry.id === previous.id);
        assert.ok(archived);
        assert.equal(archived.status, "ARCHIVED");
        assert.equal(archived.reason, previous.reason);
        assert.equal(archived.effective_to?.toISOString(), changed.data.effective_from);
        assert.deepEqual(archived.effective_from, previous.effective_from);
        assert.equal(changed.data.rate_percent, "0.000000");
        assert.equal(changed.data.contract_approval_present, false);

        const [third, fourth] = await Promise.all(["concorrente-a", "concorrente-b"].map((client_action_id) =>
          createPlatformPayoutShareVersion(repository, context, { ...body, rate_percent: "0.000000", client_action_id })));
        await Promise.all([third, fourth].map((entry) => activatePlatformPayoutShareVersion(
          repository, context, entry.data.id, { reason: "Ativação concorrente", client_action_id: entry.data.id },
        )));
        const concurrentlyUpdated = (await readState()).versions;
        assert.equal(concurrentlyUpdated.filter((entry) => entry.status === "ACTIVE").length, 1);
        assert.deepEqual(concurrentlyUpdated.map((entry) => entry.version), concurrentlyUpdated.map((_, index) => index + 1));
        assert.equal(concurrentlyUpdated.filter((entry) =>
          [third.data.id, fourth.data.id].includes(entry.id) && entry.status === "ARCHIVED").length, 1);
      });


      await t.test("CA-F2-07: histórico ordenado e taxa vigente têm projeção pública por organização", async () => {
        const draft = await createPlatformPayoutShareVersion(repository, context, {
          rate_percent: "0.000000", reason: "desligar a fatia", client_action_id: "criar-leitura",
        });
        const active = await activatePlatformPayoutShareVersion(repository, context, draft.data.id, {
          reason: "ativar desativação", client_action_id: "ativar-leitura",
        });
        const next = await createPlatformPayoutShareVersion(repository, context, {
          rate_percent: "2.500000", reason: "nova taxa comercial", client_action_id: "criar-leitura-futura",
        });
        assert.deepEqual(await getActivePlatformPayoutShare(repository, tenantId), active.data);
        const history = await listPlatformPayoutShareVersions(repository, tenantId);
        assert.deepEqual(history.slice(0, 2), [next.data, active.data]);
        assert.deepEqual(history.map(({ version }) => version), history.map((_, i) => history.length - i));

        const emptyTenant = randomUUID();
        await admin.$executeRaw`
          INSERT INTO tenants (id, name, slug) VALUES (${emptyTenant}::uuid, 'Fixture sem configuração comercial', ${emptyTenant})
        `;
        assert.equal(await getActivePlatformPayoutShare(repository, emptyTenant), null);
        assert.deepEqual(await listPlatformPayoutShareVersions(repository, emptyTenant), []);
        const missingTenant = randomUUID();
        await assert.rejects(getActivePlatformPayoutShare(repository, missingTenant), {
          statusCode: 404, reason: "org_not_found",
        });
        await assert.rejects(listPlatformPayoutShareVersions(repository, missingTenant), {
          statusCode: 404, reason: "org_not_found",
        });
      });
    } finally {
      await role.drop();
    }
  } finally {
    await admin.$disconnect();
  }
});

// T-17b (EF2-07/CA-F2-07, plano:567,610): organizações A e B semeadas; a porta HTTP opera UMA
// organização do path sob withTenantRls — rateId de B nas rotas de A → 404 opaco rate_not_found;
// após criar/aprovar/ativar em A, o snapshot INTEGRAL de B (versões + recibos + auditoria) é
// IDÊNTICO. Postgres: roda no GitHub (backend-postgres), não na máquina local.
test("T-17b: porta HTTP da fatia comercial isola as organizações A e B", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");

  const admin = createPrismaClient(connectionString);
  try {
    const role = await createEphemeralRole(admin, connectionString);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const actorUserId = randomUUID();
    try {
      await admin.$executeRaw`
        INSERT INTO tenants (id, name, slug) VALUES
          (${tenantA}::uuid, 'Fixture A da porta comercial', ${tenantA}),
          (${tenantB}::uuid, 'Fixture B da porta comercial', ${tenantB})
      `;
      await admin.$executeRaw`
        INSERT INTO users (id, tenant_id, name, email)
        VALUES (${actorUserId}::uuid, ${tenantA}::uuid, 'Operador da plataforma', ${`${actorUserId}@example.test`})
      `;

      const [{ default: express }, { createPlatformRouter }] = await Promise.all([
        import("express"),
        import("../src/modules/platform/platform.routes.js"),
      ]);
      const repository = createPlatformPayoutSharePrismaRepository(role.client);
      let currentRepository = repository;
      const app = express();
      app.use(express.json());
      app.use("/api/v1/platform", createPlatformRouter(
        undefined, undefined, undefined, undefined, undefined, undefined, async () => currentRepository));
      const server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/platform`;
      const request = async (path: string, method = "GET", body?: unknown) => {
        const response = await fetch(`${base}${path}`, {
          method,
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "platform",
            "x-user-id": actorUserId,
            "x-role": "platform_admin",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: await response.json() as { data?: any; error?: { reason?: string } } };
      };
      // Snapshot INTEGRAL de B lido pelo admin (fora da RLS): nada em B pode mudar.
      const snapshotOf = async (tenantId: string) => ({
        versions: await admin.$queryRaw`
          SELECT id, rate_percent, status, version, reason, effective_from, effective_to,
                 contract_approved_at, contract_approved_by, created_by, updated_by, updated_at
          FROM platform_payout_share_rates WHERE tenant_id = ${tenantId}::uuid ORDER BY version`,
        receipts: await admin.$queryRaw`
          SELECT actor_user_id, action_kind, client_action_id, request_fingerprint,
                 result_rate_id, result_version, result_http_status, result_public_snapshot
          FROM platform_payout_share_action_receipts WHERE tenant_id = ${tenantId}::uuid
          ORDER BY action_kind COLLATE "C", client_action_id COLLATE "C"`,
        audits: await admin.$queryRaw`
          SELECT actor_user_id, action, entity, entity_id, metadata
          FROM audit_logs WHERE tenant_id = ${tenantId}::uuid ORDER BY id`,
      });

      try {
        // G1: fail after the receipt is written, inside the same transaction as the version and audit.
        const beforeFailure = await snapshotOf(tenantA);
        const writes: string[] = [];
        const failingClient = role.client.$extends({
          query: {
            platformPayoutShareRate: { async create({ args, query }) {
              const result = await query(args); writes.push("version"); return result;
            } },
            auditLog: { async create({ args, query }) {
              const result = await query(args); writes.push("audit"); return result;
            } },
            platformPayoutShareActionReceipt: { async create({ args, query }) {
              await query(args);
              writes.push("receipt");
              throw Object.assign(new Error("Database connection closed during the transaction"), { code: "P1017" });
            } },
          },
        });
        currentRepository = createPlatformPayoutSharePrismaRepository(failingClient as unknown as PrismaClient);
        const failedResponse = await fetch(`${base}/tenants/${tenantA}/payout-share-rate/versions`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-tenant-id": "platform", "x-user-id": actorUserId, "x-role": "platform_admin" },
          body: JSON.stringify({ rate_percent: "3", reason: "Teste de rollback HTTP", client_action_id: "g1-http-rollback" }),
        });
        assert.equal(failedResponse.status, 500);
        assert.deepEqual(writes, ["version", "audit", "receipt"]);
        assert.deepEqual(await snapshotOf(tenantA), beforeFailure);
        currentRepository = repository;
        const draftB = await request(`/tenants/${tenantB}/payout-share-rate/versions`, "POST",
          { rate_percent: "5", reason: "Condição comercial de B", client_action_id: "t17b-b-criar" });
        assert.equal(draftB.status, 201);
        assert.equal(draftB.body.data?.status, "DRAFT");
        const beforeB = await snapshotOf(tenantB);

        const created = await request(`/tenants/${tenantA}/payout-share-rate/versions`, "POST",
          { rate_percent: "2.5", reason: "Condição comercial de A", client_action_id: "t17b-a-criar" });
        assert.equal(created.status, 201);
        const approved = await request(
          `/tenants/${tenantA}/payout-share-rate/versions/${created.body.data?.id}/contract-approval`, "POST",
          { approval_reference: "Contrato de A", reason: "Aprovar condição de A", client_action_id: "t17b-a-aprovar" });
        assert.equal(approved.status, 200);
        assert.equal(approved.body.data?.contract_approval_present, true);

        const crossApprove = await request(
          `/tenants/${tenantA}/payout-share-rate/versions/${draftB.body.data?.id}/contract-approval`, "POST",
          { approval_reference: "Contrato de B", reason: "Aprovar B pela porta de A", client_action_id: "t17b-cruzado-1" });
        assert.equal(crossApprove.status, 404, "rateId de B na rota de A é opaco");
        assert.equal(crossApprove.body.error?.reason, "rate_not_found");
        const crossActivate = await request(
          `/tenants/${tenantA}/payout-share-rate/versions/${draftB.body.data?.id}/activate`, "POST",
          { reason: "Ativar B pela porta de A", client_action_id: "t17b-cruzado-2" });
        assert.equal(crossActivate.status, 404);
        assert.equal(crossActivate.body.error?.reason, "rate_not_found");

        const activated = await request(
          `/tenants/${tenantA}/payout-share-rate/versions/${created.body.data?.id}/activate`, "POST",
          { reason: "Ativar condição de A", client_action_id: "t17b-a-ativar" });
        assert.equal(activated.status, 200);
        assert.equal(activated.body.data?.status, "ACTIVE");

        assert.deepEqual(await snapshotOf(tenantB), beforeB, "editar A não muda o snapshot integral de B");

        const currentA = await request(`/tenants/${tenantA}/payout-share-rate`);
        assert.equal(currentA.status, 200);
        assert.equal(currentA.body.data?.rate_percent, "2.500000");
        assert.equal(currentA.body.data?.status, "ACTIVE");
        const currentB = await request(`/tenants/${tenantB}/payout-share-rate`);
        assert.equal(currentB.status, 200);
        assert.equal(currentB.body.data, null, "DRAFT de B não é vigente");
        const historyB = await request(`/tenants/${tenantB}/payout-share-rate/versions`);
        assert.equal(historyB.status, 200);
        assert.deepEqual((historyB.body.data ?? []).map((row: { id: string }) => row.id), [draftB.body.data?.id]);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    } finally {
      await role.drop();
    }
  } finally {
    await admin.$disconnect();
  }
});
