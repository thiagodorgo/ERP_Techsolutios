import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-LEG-M03-04b (fatia F2b) — recibo v2 da quitação no PostgreSQL, pela ROTA REAL, sob papel efêmero NOSUPERUSER
// NOBYPASSRLS (o dono do banco atravessa a RLS e não provaria nada).
//   T-02 — entrada efetiva (entered_at, nunca declared_entered_at) no fuso do pátio, tipo de veículo, DRV e origem;
//   T-05 — o logo congelado: trocar e remover o logo da filial não muda o recibo antigo (texto e bytes pela rota
//     /logo); apagar o anexo marcado direto recusa com 409 e linha e blob ficam; o recibo novo usa o logo novo; a
//     marca preserva as outras chaves do metadata;
//   T-07 — rota do recibo e do logo: sem cada portão 403; outra organização, outro pátio e id desconhecido 404
//     uniforme; header/body com a organização B não mudam o escopo;
//   T-08 — falha injetada em cada leitura complementar e antes/depois do snapshot, pela rota: zero ato, título,
//     lançamento ou carimbo; a marca do logo volta junto (rollback); nada sensível na resposta nem na auditoria;
//   SEM-FILIAL — pátio sem filial e processo sem pátio quitam; o recibo sai sem timbre (EM-F2B-SEM-FILIAL).
import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import express from "express";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { JPEG_BYTES, PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { abrirCaixa } from "./helpers/financeiro-montagem.js";
import { assertYardFixturePhase, historicalYardFixture, runHistoricalYardFixture } from "./helpers/yard-branch-f10-drill.js";

const connectionString = process.env.DATABASE_URL;
const PERMISSIONS = [
  "charging:create",
  "charging:read",
  "charging:settle",
  "impound:read",
  "screen:impound_charges",
  "screen:impound_settlement",
  "screen:financial_receipt_detail",
  "branches:read",
  "branches:update",
];

type Json = Record<string, any>;
type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { status: number; text: string; body: Json };

if (!connectionString) {
  test("B-LEG-M03-04b · recibo v2 no PostgreSQL exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  const tenants: string[] = [];
  let attachmentService: any;
  let branchService: any;

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } catch {
      // o módulo de uso de nuvem é opcional para esta suíte
    }
    await role?.drop();
    if (admin && tenants.length > 0) await purgeTenants(admin, tenants);
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  const headersFor = (actor: Actor, permissions: readonly string[] = PERMISSIONS): Record<string, string> => ({
    "content-type": "application/json",
    "x-tenant-id": actor.tenantId,
    "x-user-id": actor.userId,
    "x-role": "tenant_admin",
    "x-permissions": permissions.join(","),
  });

  async function call(url: string, actor: Actor, method: string, route: string, body?: unknown, permissions?: readonly string[]): Promise<Reply> {
    const response = await fetch(url + route, {
      method,
      headers: headersFor(actor, permissions),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: Json = {};
    try {
      parsed = text ? (JSON.parse(text) as Json) : {};
    } catch {
      parsed = {};
    }
    return { status: response.status, text, body: parsed };
  }

  async function fetchBytes(actor: Actor, route: string, permissions?: readonly string[]): Promise<{ status: number; bytes: Buffer; reason?: string }> {
    const response = await fetch(baseUrl + route, { headers: headersFor(actor, permissions) });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (response.status !== 200) {
      let reason: string | undefined;
      try {
        reason = (JSON.parse(bytes.toString("utf8")) as Json).error?.reason;
      } catch {
        reason = undefined;
      }
      return { status: response.status, bytes, reason };
    }
    return { status: 200, bytes };
  }

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;
  const count = async (sql: string, ...params: unknown[]): Promise<number> =>
    Number(((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ n: bigint | number }>)[0]!.n);
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

  type World = Awaited<ReturnType<typeof seedWorld>>;

  async function seedWorld(tag: string) {
    const slug = `m0304b-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    tenants.push(tenantId);
    const branch = await one(
      `INSERT INTO branches (tenant_id, name, code, street, number, district, city, state, phone, company_email, cnpj)
       VALUES ($1::uuid, 'Pátio Modelo Ltda', 'PM', 'Rua das Flores', '100', 'Centro', 'Manaus', 'AM', '(92) 3000-0000',
               'contato@example.invalid', '11222333000181') RETURNING id`,
      tenantId,
    );
    const yard = await one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, timezone) VALUES ($1::uuid, $2::uuid, 'Pátio Norte', 'Rua 1', 'America/Manaus') RETURNING id`,
      tenantId,
      branch,
    );
    const otherYard = await one(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio Sul', 'Rua 2') RETURNING id`,
      tenantId,
      branch,
    );
    const yardNoBranch = tag === "semfilial" && historicalYardFixture
      ? await one(`INSERT INTO yards (tenant_id, name, address) VALUES ($1::uuid, 'Pátio Avulso', 'Rua 3') RETURNING id`, tenantId)
      : null;
    const user = (name: string) =>
      one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, `${slug}-${name}@example.invalid`);
    const ao = await user("ao");
    const ay = await user("ay");
    await admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
      tenantId,
      ao,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)`,
      tenantId,
      ay,
      otherYard,
    );
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const vehicleType = await one(
      `INSERT INTO vehicle_types (tenant_id, name, category) VALUES ($1::uuid, 'Motocicleta', 'MOTO') RETURNING id`,
      tenantId,
    );
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Caixa', 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
    );
    // B-GRV-PATIO-INTEGRACOES (CA-05, da main): a baixa manual só entra na conta cadastrada do pátio do processo. Só
    // arranjo: a conta do teste é a cadastrada em todos os pátios da organização.
    await admin.$executeRawUnsafe(`UPDATE yards SET financial_account_id = $1::uuid WHERE tenant_id = $2::uuid`, account, tenantId);
    await abrirCaixa(admin, tenantId, account); // B-J4: receber em dinheiro exige caixa (D-DONO-2212-CINCO, item 3)
    // Entrada efetiva 10/03/2026 03:30 UTC = 09/03/2026 23:30 em Manaus; a declarada (01/03) nunca entra no recibo.
    const process = (yardId: string | null) =>
      one(
        `INSERT INTO impound_processes (owner_name, tenant_id, profile_id, yard_id, vehicle_unidentified, vehicle_plate, vehicle_brand,
           vehicle_model, vehicle_color, vehicle_type_id, removal_document_number, status, entered_at, declared_entered_at, origin_authority)
         VALUES ('Pessoa proprietária', $1::uuid, $2::uuid, $3::uuid, false, 'ABC1D23', 'Marca X', 'Modelo Y', 'Prata', $4::uuid, 'DRV-2026-0042',
           'ACTIVE_CUSTODY', '2026-03-10T03:30:00Z', '2026-03-01T12:00:00Z', 'Órgão de Trânsito Municipal') RETURNING id`,
        tenantId,
        profile,
        yardId,
        vehicleType,
      );
    const slugB = `${slug}-b`;
    const tenantB = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slugB);
    tenants.push(tenantB);
    const b1 = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'b1', $2, 'active') RETURNING id`, tenantB, `${slugB}@example.invalid`);
    await admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
      tenantB,
      b1,
    );
    return {
      tenantId,
      tenantB,
      branch,
      yard,
      yardNoBranch,
      account,
      process,
      ao: { tenantId, userId: ao } as Actor,
      ay: { tenantId, userId: ay } as Actor,
      b1: { tenantId: tenantB, userId: b1 } as Actor,
    };
  }

  const charges = (processId: string) => `/api/v1/impound-processes/${processId}/charges`;
  const receiptPath = (processId: string, settlementId: string) => `/api/v1/impound-processes/${processId}/settlement-receipt/${settlementId}`;
  const settleBody = (w: World, amount = "40.00") => ({ account_id: w.account, payment_method: "cash", amount, client_action_id: randomUUID() });

  async function settleOnce(w: World, processId: string, url = baseUrl): Promise<string> {
    const created = await call(baseUrl, w.ao, "POST", charges(processId), { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
    assert.equal(created.status, 201, `semente: cobrança: ${created.text}`);
    const settled = await call(url, w.ao, "POST", `${charges(processId)}/settle`, settleBody(w));
    assert.equal(settled.status, 200, `quitação: ${settled.text}`);
    return settled.body.data.settlement.id as string;
  }

  async function uploadLogo(w: World, bytes: Buffer, name: string, mime: string): Promise<string> {
    const actor = { tenantId: w.tenantId, userId: w.ao.userId, roles: ["manager"], permissions: ["branches:update", "branches:read"] };
    const uploaded = await branchService.uploadLogo(actor, w.branch, { entityType: "", entityId: "", file: uploadFile(bytes, name, mime) });
    return uploaded.attachment.id as string;
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS e o app real no modo prisma", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    role = await createEphemeralRole(admin, connectionString!);
    const [posture] = (await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Array<{
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const [{ AttachmentService }, { RlsPrismaAttachmentRepository }, { BranchService }, { RlsPrismaBranchRepository }] = await Promise.all([
      import("../src/modules/attachments/attachment.service.js"),
      import("../src/modules/attachments/attachment-prisma.repository.js"),
      import("../src/modules/branches/branch.service.js"),
      import("../src/modules/branches/branch-prisma.repository.js"),
    ]);
    const branchRepo = new RlsPrismaBranchRepository(role.client);
    attachmentService = new AttachmentService(new RlsPrismaAttachmentRepository(role.client), {
      entityTypes: () => ["branch"],
      descriptorFor: (kind: string) =>
        kind === "branch"
          ? {
              permRead: "branches:read",
              permCreate: "branches:update",
              permUpdate: "branches:update",
              get: async (actor: { tenantId: string }, id: string) => branchRepo.findById(actor.tenantId, id),
            }
          : undefined,
    } as never);
    branchService = new BranchService(branchRepo, async () => attachmentService);
  });

  test("T-02 entrada efetiva no fuso do pátio, tipo de veículo, DRV, origem e timbre da filial", async () => {
    const w = await seedWorld("t02");
    const processId = await w.process(w.yard);
    const settlementId = await settleOnce(w, processId);
    const reply = await call(baseUrl, w.ao, "GET", receiptPath(processId, settlementId));
    assert.equal(reply.status, 200, reply.text);
    const data = reply.body.data;
    assert.equal(data.version, 2);
    assert.deepEqual(data.entry, { date: "2026-03-09", time: "23:30", timezone: "America/Manaus" }, "entered_at no fuso do pátio; nunca a declarada");
    assert.deepEqual(data.call, { origin: "Órgão de Trânsito Municipal", removalDocumentNumber: "DRV-2026-0042" });
    assert.equal(data.vehicle.type, "Motocicleta", "nome do tipo de veículo do cadastro");
    assert.equal(data.vehicle.plate, "ABC1D23");
    assert.equal(data.vehicle.brand, "Marca X");
    assert.equal(data.vehicle.model, "Modelo Y");
    assert.equal(data.vehicle.color, "Prata");
    assert.equal(data.letterhead.legalName, "Pátio Modelo Ltda");
    assert.equal(data.letterhead.street, "Rua das Flores");
    assert.equal(data.letterhead.number, "100");
    assert.equal(data.letterhead.district, "Centro");
    assert.equal(data.letterhead.city, "Manaus");
    assert.equal(data.letterhead.state, "AM");
    assert.equal(data.letterhead.phone, "(92) 3000-0000");
    assert.equal(data.letterhead.email, "contato@example.invalid");
    assert.equal(data.letterhead.cnpj, "11222333000181");
    assert.equal(data.letterhead.logoAvailable, false, "filial sem logo → sem logo no recibo");
    assert.equal(reply.text.includes(w.branch), false, "o id da filial não sai no DTO");
    assert.equal(reply.text.includes(w.tenantId), false, "o tenant não sai no DTO");
    assert.equal(reply.text.includes("2026-03-01"), false, "a entrada declarada não aparece no recibo");
  });

  test("T-05 logo congelado: troca e remoção não mudam o recibo antigo; o anexo marcado não se apaga", async () => {
    const w = await seedWorld("t05");
    const bytes1 = Buffer.concat([PNG_BYTES, Buffer.from([1])]);
    const logo1 = await uploadLogo(w, bytes1, "logo-1.png", "image/png");
    await admin.$executeRawUnsafe(
      `UPDATE attachments SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"description":"Logo oficial"}'::jsonb WHERE id = $1::uuid`,
      logo1,
    );
    const processId = await w.process(w.yard);
    const settlement1 = await settleOnce(w, processId);
    const [meta1] = (await admin.$queryRawUnsafe(`SELECT metadata FROM attachments WHERE id = $1::uuid`, logo1)) as Array<{ metadata: Json }>;
    assert.equal(meta1!.metadata.retainedForManualSettlementReceipt, true, "a quitação marca o logo do recibo");
    assert.equal(meta1!.metadata.description, "Logo oficial", "o merge preserva as outras chaves do metadata");
    const before = await call(baseUrl, w.ao, "GET", receiptPath(processId, settlement1));
    assert.equal(before.status, 200, before.text);
    assert.equal(before.body.data.letterhead.logoAvailable, true);
    const logoPath1 = `${receiptPath(processId, settlement1)}/logo`;
    const firstBytes = await fetchBytes(w.ao, logoPath1);
    assert.equal(firstBytes.status, 200);
    assert.equal(sha(firstBytes.bytes), sha(bytes1), "a rota /logo devolve os bytes do logo congelado");

    // Troca do logo da filial: o anterior é desvinculado, mas fica (marcado); o recibo antigo segue igual.
    const logo2 = await uploadLogo(w, JPEG_BYTES, "logo-2.jpg", "image/jpeg");
    assert.notEqual(logo2, logo1);
    const afterSwap = await call(baseUrl, w.ao, "GET", receiptPath(processId, settlement1));
    assert.equal(afterSwap.text, before.text, "o recibo antigo é o mesmo texto depois da troca do logo");
    const swapBytes = await fetchBytes(w.ao, logoPath1);
    assert.equal(sha(swapBytes.bytes), sha(bytes1), "os bytes do logo do recibo antigo continuam os mesmos");

    // Apagar o anexo marcado direto: 409, linha e blob ficam.
    const actor = { tenantId: w.tenantId, userId: w.ao.userId, roles: ["manager"], permissions: ["branches:update", "branches:read"] };
    await assert.rejects(
      () => attachmentService.deleteAttachment(actor, logo1),
      (error: any) => {
        assert.equal(error.statusCode, 409);
        assert.equal(error.reason, "attachment_retained_by_receipt");
        return true;
      },
    );
    const [row1] = (await admin.$queryRawUnsafe(`SELECT deleted_at, status FROM attachments WHERE id = $1::uuid`, logo1)) as Array<{
      deleted_at: Date | null;
      status: string;
    }>;
    assert.deepEqual(row1, { deleted_at: null, status: "stored" }, "a linha do anexo marcado fica viva");

    // Recibo novo usa o logo novo.
    const settlement2 = await settleOnce(w, processId);
    const logoPath2 = `${receiptPath(processId, settlement2)}/logo`;
    const secondBytes = await fetchBytes(w.ao, logoPath2);
    assert.equal(secondBytes.status, 200);
    assert.equal(sha(secondBytes.bytes), sha(JPEG_BYTES), "o recibo novo congela o logo novo");

    // Remoção do logo da filial: os dois recibos seguem com os seus logos.
    await branchService.removeLogo(actor, w.branch);
    const [branchRow] = (await admin.$queryRawUnsafe(`SELECT logo_attachment_id FROM branches WHERE id = $1::uuid`, w.branch)) as Array<{
      logo_attachment_id: string | null;
    }>;
    assert.equal(branchRow!.logo_attachment_id, null, "a filial ficou sem logo");
    assert.equal(sha((await fetchBytes(w.ao, logoPath1)).bytes), sha(bytes1));
    assert.equal(sha((await fetchBytes(w.ao, logoPath2)).bytes), sha(JPEG_BYTES));
    const afterRemove = await call(baseUrl, w.ao, "GET", receiptPath(processId, settlement1));
    assert.equal(afterRemove.text, before.text, "o recibo antigo é o mesmo texto depois da remoção do logo");
  });

  test("T-07 portões e recorte: 403 sem cada portão; 404 uniforme para outra organização, outro pátio e id desconhecido", async () => {
    const w = await seedWorld("t07");
    await uploadLogo(w, Buffer.concat([PNG_BYTES, Buffer.from([7])]), "logo-7.png", "image/png");
    const processId = await w.process(w.yard);
    const settlementId = await settleOnce(w, processId);
    const routes = [receiptPath(processId, settlementId), `${receiptPath(processId, settlementId)}/logo`];
    for (const route of routes) {
      for (const missing of ["impound:read", "screen:financial_receipt_detail"]) {
        const reply = await fetchBytes(w.ao, route, PERMISSIONS.filter((permission) => permission !== missing));
        assert.equal(reply.status, 403, `${route} sem ${missing}`);
        assert.equal(reply.reason, "permission_required");
      }
      const ok = await fetchBytes(w.ao, route);
      assert.equal(ok.status, 200, `${route} com os dois portões`);
      const denied: Array<[string, Actor, string]> = [
        ["outra organização", w.b1, route],
        ["outro pátio", w.ay, route],
        ["id desconhecido", w.ao, route.replace(settlementId, randomUUID())],
      ];
      const bodies = new Set<string>();
      for (const [who, actor, path] of denied) {
        const reply = await fetchBytes(actor, path);
        assert.equal(reply.status, 404, `${who} em ${path}`);
        assert.equal(reply.reason, "settlement_not_found", `${who}: 404 uniforme`);
        bodies.add(reply.bytes.toString("utf8"));
      }
      assert.equal(bodies.size, 1, `${route}: o corpo do 404 é o mesmo nos três casos`);
    }

    // A organização vem do ator autenticado: o body com a organização B não muda o escopo do ato.
    const created = await call(baseUrl, w.ao, "POST", charges(processId), { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
    assert.equal(created.status, 201, created.text);
    const forged = await call(baseUrl, w.ao, "POST", `${charges(processId)}/settle`, { ...settleBody(w), tenant_id: w.tenantB, tenantId: w.tenantB });
    assert.ok(forged.status === 200 || forged.status === 400, `body forjado: ${forged.status} ${forged.text}`);
    assert.equal(await count(`SELECT count(*) AS n FROM impound_manual_settlements WHERE tenant_id = $1::uuid`, w.tenantB), 0, "nada na organização B");
    assert.equal(await count(`SELECT count(*) AS n FROM financial_titles WHERE tenant_id = $1::uuid`, w.tenantB), 0);
    // O ator de B com header de B não lê o recibo de A nem pelo logo (já provado acima com 404 uniforme).
  });

  const FAULTS = ["sources-before", "sources-after", "retain-before", "retain-after", "insert-before", "insert-after"] as const;
  type Fault = (typeof FAULTS)[number];

  function injectFault(ctx: any, point: Fault): any {
    const boom = () => {
      throw new Error(`falha injetada ${point}`);
    };
    if (point === "sources-before") return { ...ctx, loadReceiptSources: async () => boom() };
    if (point === "sources-after")
      return {
        ...ctx,
        loadReceiptSources: async (...args: unknown[]) => {
          await ctx.loadReceiptSources(...args);
          boom();
        },
      };
    if (point === "retain-before") return { ...ctx, retainReceiptLogo: async () => boom() };
    if (point === "retain-after")
      return {
        ...ctx,
        retainReceiptLogo: async (...args: unknown[]) => {
          const retained = await ctx.retainReceiptLogo(...args);
          assert.equal(retained, true, "a marca pegou antes da falha");
          boom();
        },
      };
    const settlements = new Proxy(ctx.settlements, {
      get(target, property) {
        if (property === "insert") {
          return async (input: unknown) => {
            if (point === "insert-before") boom();
            await target.insert(input);
            boom();
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { ...ctx, settlements };
  }

  async function withFaultyRoute(point: Fault, callback: (url: string) => Promise<void>): Promise<void> {
    const [{ ChargeService }, { createPrismaChargeRepository, createPrismaSettlementUnitRunner }, { createResolveTariff }, { createChargeRouter }] = await Promise.all([
      import("../src/modules/charging/charge.service.js"),
      import("../src/modules/charging/charge-prisma.repository.js"),
      import("../src/modules/tariffs/tariff-resolution.js"),
      import("../src/modules/charging/charge.routes.js"),
    ]);
    const real = await createPrismaSettlementUnitRunner();
    const runner = {
      run: (tenantId: string, work: (ctx: any) => Promise<unknown>) => real.run(tenantId, (ctx) => work(injectFault(ctx, point))),
      peekSettlement: (...args: Parameters<typeof real.peekSettlement>) => real.peekSettlement(...args),
      findSettlementById: (...args: Parameters<typeof real.findSettlementById>) => real.findSettlementById(...args),
    };
    const service = new ChargeService(await createPrismaChargeRepository(), await createResolveTariff(), undefined, undefined, async () => runner as never);
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createChargeRouter(async () => service));
    const faulty = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => faulty.once("listening", resolve));
    try {
      await callback(`http://127.0.0.1:${(faulty.address() as AddressInfo).port}`);
    } finally {
      await new Promise<void>((resolve) => faulty.close(() => resolve()));
    }
  }

  test("T-08 falha em cada leitura complementar e antes/depois do snapshot: nada persiste, a marca volta", async () => {
    const w = await seedWorld("t08");
    const logo = await uploadLogo(w, Buffer.concat([PNG_BYTES, Buffer.from([8])]), "logo-8.png", "image/png");
    const processId = await w.process(w.yard);
    const created = await call(baseUrl, w.ao, "POST", charges(processId), { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
    assert.equal(created.status, 201, created.text);
    const [secret] = (await admin.$queryRawUnsafe(`SELECT storage_key, checksum_sha256 FROM attachments WHERE id = $1::uuid`, logo)) as Array<{
      storage_key: string | null;
      checksum_sha256: string | null;
    }>;
    for (const point of FAULTS) {
      await withFaultyRoute(point, async (url) => {
        const reply = await call(url, w.ao, "POST", `${charges(processId)}/settle`, settleBody(w));
        // O erro genérico sai pelo sendRouteError de sempre (4xx/5xx, texto público); o que importa é não virar sucesso.
        assert.ok(reply.status >= 400, `${point}: a falha injetada não vira sucesso (${reply.status} ${reply.text})`);
        assert.equal(reply.body.data, undefined, `${point}: nenhum recibo na resposta`);
        for (const needle of [w.tenantId, logo, w.branch, secret!.storage_key, secret!.checksum_sha256]) {
          if (needle) assert.equal(reply.text.includes(needle), false, `${point}: a resposta não carrega ${needle}`);
        }
      });
      assert.equal(await count(`SELECT count(*) AS n FROM impound_manual_settlements WHERE tenant_id = $1::uuid`, w.tenantId), 0, `${point}: zero ato`);
      assert.equal(await count(`SELECT count(*) AS n FROM financial_titles WHERE tenant_id = $1::uuid`, w.tenantId), 0, `${point}: zero título`);
      assert.equal(await count(`SELECT count(*) AS n FROM financial_entries WHERE tenant_id = $1::uuid`, w.tenantId), 0, `${point}: zero lançamento`);
      assert.equal(
        await count(`SELECT count(*) AS n FROM process_charges WHERE tenant_id = $1::uuid AND settled_at IS NOT NULL`, w.tenantId),
        0,
        `${point}: nenhuma cobrança carimbada`,
      );
      const [meta] = (await admin.$queryRawUnsafe(`SELECT metadata FROM attachments WHERE id = $1::uuid`, logo)) as Array<{ metadata: Json }>;
      assert.equal(meta!.metadata.retainedForManualSettlementReceipt, undefined, `${point}: a marca do logo voltou com o rollback`);
    }
    const audits = (await admin.$queryRawUnsafe(`SELECT metadata::text AS m FROM audit_logs WHERE tenant_id = $1::uuid`, w.tenantId)) as Array<{ m: string | null }>;
    for (const { m } of audits) {
      for (const needle of [secret!.storage_key, secret!.checksum_sha256]) {
        if (needle && m) assert.equal(m.includes(needle), false, "a auditoria não carrega chave de storage nem checksum");
      }
    }
    // Controle: sem falha, a mesma quitação passa (o arnês não fabrica a recusa).
    const settled = await call(baseUrl, w.ao, "POST", `${charges(processId)}/settle`, settleBody(w));
    assert.equal(settled.status, 200, settled.text);
    assert.equal(await count(`SELECT count(*) AS n FROM impound_manual_settlements WHERE tenant_id = $1::uuid`, w.tenantId), 1);
  });

  // "Processo sem pátio" saiu deste caso ao integrar a main: com B-GRV-PATIO-INTEGRACOES (#948) a baixa manual sem pátio
  // responde 400 invalid_account_reference (não há conta cadastrada). Pergunta ao dono registrada (P-M0304-SEM-PATIO).
  test("EM-F2B-SEM-FILIAL pátio sem filial quita; o recibo sai sem timbre", async (t) => {
    if (!historicalYardFixture) {
      t.diagnostic(await runHistoricalYardFixture(connectionString, import.meta.url));
      return;
    }
    await assertYardFixturePhase(admin);
    const w = await seedWorld("semfilial");
    assert.ok(w.yardNoBranch, "a fixture histórica cria pátio sem filial");
    for (const [label, yardId] of [["pátio sem filial", w.yardNoBranch]] as const) {
      const processId = await w.process(yardId);
      const settlementId = await settleOnce(w, processId);
      const reply = await call(baseUrl, w.ao, "GET", receiptPath(processId, settlementId));
      assert.equal(reply.status, 200, `${label}: ${reply.text}`);
      const letterhead = reply.body.data.letterhead;
      assert.deepEqual(
        letterhead,
        {
          logoAvailable: false,
          legalName: null,
          street: null,
          number: null,
          district: null,
          city: null,
          state: null,
          phone: null,
          email: null,
          cnpj: null,
          signatoryName: null,
        },
        `${label}: timbre nulo`,
      );
      assert.equal(await count(`SELECT count(*) AS n FROM financial_titles WHERE tenant_id = $1::uuid AND source_id = $2::uuid`, w.tenantId, settlementId), 1, `${label}: o título nasceu`);
      const logo = await fetchBytes(w.ao, `${receiptPath(processId, settlementId)}/logo`);
      assert.equal(logo.status, 404, `${label}: sem logo, a rota /logo responde 404`);
    }
  });
}

async function purgeTenants(admin: any, tenantIds: readonly string[]): Promise<void> {
  const tables = (await admin.$queryRawUnsafe(
    `SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id' AND data_type = 'uuid'
        AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE')`,
  )) as Array<{ table_name: string }>;
  await admin.$transaction(
    async (tx: any) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
      for (const { table_name } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
      }
      await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, tenantIds);
    },
    { timeout: 60_000 },
  );
}
