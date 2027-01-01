import { renderNoticeEdictPdf } from "../src/modules/impound/impound.notification-edict.pdf.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import type { Server } from "node:http";
import path from "node:path";
import test, { after, before } from "node:test";

import { getBaseUrl, jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import { cpfDeTeste } from "./helpers/cpf-de-teste.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import { JPEG_BYTES, PDF_BYTES } from "./helpers/upload-fixtures.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

// B-DEPLOY-ACESSOS-INICIAIS (F6) — a trava por área, com login de verdade, app de produção e PostgreSQL sob papel sem
// superusuário e sem bypass de RLS. A classe de cada rota vem de `src/modules/navigation/yard-areas.ts`.
//   T-23  · toda rota FECHADA recusa quem é de um pátio, de uma filial ou de pátio nenhum, com a mesma resposta fixa e sem
//           gravar nada; quem vê a empresa inteira não recebe essa recusa;
//   T-23b · a trava deixa passar toda rota das outras classes; o que é do pátio B responde como o inexistente nas áreas que
//           têm este arquivo como prova;
//   T-23c · o balcão INTEIRO passa com pessoa restrita: entrada, vistoria, diárias, liberação, quitação, saída e OS;
//   T-25  · administrador restrito não cria nem redefine pessoa de outro pátio; o da empresa inteira faz as seis ações.
//           O administrador sem alcance gravado (o segundo da organização) vale como empresa inteira.
//   T-25b · quem escreve perfil ou alcance não deixa ninguém alcançar mais que ele, nem mexe em quem já alcança mais: rota,
//           serviço e corrida.
// A pessoa das T-23, T-23b e T-25 tem TODAS as permissões do catálogo gravadas: a recusa medida é a do alcance.
const connectionString = process.env.DATABASE_URL;
const ESTE_ARQUIVO = "tests/b-deploy-trava-area-db.test.ts";
const MOTIVO = "area_needs_whole_company";
const RECUSA = {
  error: { code: "FORBIDDEN", reason: MOTIVO, message: "Esta área ainda não separa por pátio. Só quem vê a empresa inteira entra." },
};

type Json = Record<string, any>;
type Pessoa = { readonly userId: string; readonly email: string; readonly password: string; readonly headers: Record<string, string> };
type Alcance = { readonly tipo: "ORGANIZATION" | "YARD" | "BRANCH"; readonly id?: string };
type Resposta = { readonly status: number; readonly corpo: Json; readonly texto: string };
type Local = {
  readonly filial: string; readonly patio: string; readonly area: string; readonly vaga: string; readonly conta: string; readonly processo: string;
  readonly equipe: string; readonly tabela: string; readonly evento: string; readonly apresentacao: string; readonly unidade: string; readonly sinal: string;
};

if (!connectionString) {
  test("T-23 e T-25 da trava por área exigem DATABASE_URL", { skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  const pastaDeFotos = mkdtempSync(path.join(tmpdir(), "trava-area-"));
  process.env.CHECKLIST_STORAGE_LOCAL_DIR = pastaDeFotos;

  let h: SessaoRealHarness | undefined;
  let admin: any;
  let org = "";
  let a: Local;
  let b: Local;
  let perfil = "";
  let autor = "";
  let porta = "";
  let servidorDaPorta: Server | undefined;
  let areas: typeof import("../src/modules/navigation/yard-areas.js");
  const restritos: Record<string, Pessoa> = {};
  let amplo: Pessoa;
  const tag = randomUUID().slice(0, 8);

  async function chamar(quem: Pessoa, metodo: string, caminho: string, corpo?: Json | FormData): Promise<Resposta> {
    const multipart = corpo instanceof FormData;
    const resposta = await fetch(`${h!.baseUrl}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...quem.headers, ...(corpo && !multipart ? { "content-type": "application/json" } : {}) },
      body: corpo === undefined ? undefined : multipart ? corpo : JSON.stringify(corpo),
    });
    // O fluxo de eventos não termina: só o corpo JSON é lido.
    if (!(resposta.headers.get("content-type") ?? "").includes("json")) {
      await resposta.body?.cancel();
      return { status: resposta.status, corpo: {}, texto: "" };
    }
    const texto = await resposta.text();
    return { status: resposta.status, corpo: texto ? JSON.parse(texto) : {}, texto };
  }
  /** Só a trava, com a sessão e o banco de verdade e um 204 no lugar da rota: no app inteiro cada pedido que passa custa
   *  segundos, e aqui passam mais de mil. Que a trava está montada, as recusas e o balcão medem no app inteiro. */
  async function naPorta(quem: Pessoa, linha: { method: string; pattern: string }): Promise<{ readonly status: number }> {
    const resposta = await fetch(`${porta}/api/v1${preencher(linha)}`, { method: linha.method, headers: quem.headers });
    await resposta.body?.cancel();
    return { status: resposta.status };
  }
  const motivo = (resposta: Resposta): string | undefined => resposta.corpo.error?.reason;

  /** Pessoa com o perfil gravado no banco. Sem `alcance`, não tem pátio nenhum. */
  async function cadastrar(nome: string, papel: string, permissoes: readonly string[], alcance?: Alcance): Promise<Omit<Pessoa, "headers">> {
    const novo = await novoUsuario(h!, org, nome, papel);
    const role = await admin.role.findFirst({ where: { tenant_id: org, key: papel } });
    if ((await admin.rolePermission.count({ where: { role_id: role.id } })) === 0) {
      for (const chave of permissoes) {
        const permission = await ensurePermission(admin, chave);
        await admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
    }
    if (alcance) {
      await admin.userAccessScope.create({
        data: {
          tenant_id: org, user_id: novo.userId, scope_type: alcance.tipo, created_by: novo.userId, updated_by: novo.userId,
          ...(alcance.tipo === "YARD" ? { yard_id: alcance.id } : alcance.tipo === "BRANCH" ? { branch_id: alcance.id } : {}),
        },
      });
    }
    return novo;
  }

  /** A mesma pessoa, que entrou pelo login. Quem só é alvo não entra: o app limita as entradas por minuto. */
  async function pessoa(nome: string, papel: string, permissoes: readonly string[], alcance?: Alcance): Promise<Pessoa> {
    const novo = await cadastrar(nome, papel, permissoes, alcance);
    const sessao = await entrar(h!, { tenantId: org, email: novo.email, password: novo.password });
    return { ...novo, headers: portador(sessao.accessToken) };
  }

  async function novoLocal(letra: string): Promise<Local> {
    const sinal = `SINAL${letra}${tag}`.toUpperCase();
    const filial = await admin.branch.create({ data: { tenant_id: org, name: `Filial ${sinal}`, code: `F${letra}${tag}`, kind: "SETOR" } });
    const conta = await admin.financialAccount.create({ data: { tenant_id: org, name: `Conta ${sinal}`, kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true } });
    const patio = await admin.yard.create({ data: { tenant_id: org, branch_id: filial.id, name: `Pátio ${sinal}`, address: `Rua ${sinal}`, financial_account_id: conta.id } });
    const area = await admin.yardArea.create({ data: { tenant_id: org, yard_id: patio.id, kind: "BLOCK", name: `Área ${sinal}` } });
    const vaga = await admin.yardSpot.create({ data: { tenant_id: org, area_id: area.id, code: `V${letra}` } });
    // O retrato do perfil no processo é preenchido pelo gatilho do banco, por isso a linha entra por SQL.
    const [processo] = (await admin.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, status, entered_at,
         removal_document_number, owner_name, vehicle_chassis, vehicle_brand, vehicle_model, vehicle_color)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, 'RELEASED_FOR_REPAIR', now() - interval '1 day',
         'DRV-' || $4, 'Proprietário de teste', 'CHASSI-' || $4, 'Marca', 'Modelo', 'Azul') RETURNING id::text`,
      org, perfil, patio.id, sinal, `Órgão ${sinal}`,
    )) as Json[];
    const liberacao = await admin.impoundRelease.create({ data: { tenant_id: org, process_id: processo!.id, recipient_name: `Retirada ${sinal}` } });
    const apresentacao = await admin.impoundPresentation.create({ data: { tenant_id: org, process_id: processo!.id, release_id: liberacao.id, due_at: new Date(Date.now() + 86_400_000) } });
    const equipe = await admin.team.create({ data: { tenant_id: org, name: `Equipe ${sinal}` } });
    const tabela = await admin.priceTable.create({ data: { tenant_id: org, branch_id: filial.id, name: `Tabela ${sinal}`, currency: "BRL", status: "published", is_active: true } });
    const unidade = await admin.authorityUnit.create({ data: { tenant_id: org, kind: "UOP", name: `Unidade ${letra}`, default_yard_id: patio.id } });
    const [evento] = (await admin.$queryRawUnsafe(
      `INSERT INTO auction_events (tenant_id, branch_id, name, auction_on, client_action_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3, now()::date + 30, gen_random_uuid(), $4::uuid, $4::uuid) RETURNING id::text`,
      org, filial.id, `Leilão ${sinal}`, autor,
    )) as Json[];
    return {
      filial: filial.id, patio: patio.id, area: area.id, vaga: vaga.id, conta: conta.id, processo: processo!.id, equipe: equipe.id,
      tabela: tabela.id, evento: evento!.id, apresentacao: apresentacao.id, unidade: unidade.id, sinal,
    };
  }

  /** O caminho da linha com os ids do local; o que o local não tem vira um id que não existe. */
  function preencher(linha: { pattern: string }, local?: Local): string {
    const ids: Record<string, string | undefined> = local
      ? {
          processId: local.processo, yardId: local.patio, areaId: local.area, spotId: local.vaga, teamId: local.equipe,
          priceTableId: local.tabela, eventId: local.evento, presentationId: local.apresentacao,
        }
      : {};
    return linha.pattern.replace(/:([A-Za-z0-9_]+)/g, (_tudo, nome: string) => ids[nome] ?? randomUUID());
  }

  /** A mesma conta que a trava faz: vê a empresa inteira? Serve para quem é só alvo e não precisa entrar. */
  async function inteira(userId: string, tenantId = org): Promise<boolean> {
    const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
    return (await new RlsUserAccessScopeRepository(h!.client).readEffectiveReachForTenant(userId, tenantId)).organizationWide;
  }

  /** Retrato de tudo o que é da organização. A sessão fica fora: o próprio pedido pode registrar o último uso dela. */
  async function retrato(): Promise<Record<string, string>> {
    const tabelas = (await admin.$queryRawUnsafe(
      `SELECT c.table_name AS nome FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE' AND c.table_name <> 'auth_sessions'
        ORDER BY 1`,
    )) as Json[];
    const saida: Record<string, string> = {};
    for (const { nome } of tabelas) {
      const [linha] = (await admin.$queryRawUnsafe(
        `SELECT count(*)::text || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS r FROM "${nome}" t WHERE tenant_id = $1::uuid`,
        org,
      )) as Json[];
      saida[nome] = linha!.r;
    }
    assert.ok(Object.keys(saida).length > 100, "o retrato cobre as tabelas da organização");
    return saida;
  }

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    admin = h.admin;
    areas = await import("../src/modules/navigation/yard-areas.js");
    const [{ env }, { PERMISSION_CATALOG }, attachments, { FakeEvidenceScanner }] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("../src/modules/attachments/attachment.storage.js"),
      import("../src/modules/evidence/evidence-storage.js"),
    ]);
    attachments.configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    const [postura] = (await h.client.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Json[];
    assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false });

    const [{ default: express }, { attachAuthenticatedActor }, { createYardAreaGate }] = await Promise.all([
      import("express"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/navigation/yard-area-gate.middleware.js"),
    ]);
    const soATrava = express();
    soATrava.use("/api/v1", attachAuthenticatedActor(), createYardAreaGate(), (_pedido, resposta) => { resposta.status(204).end(); });
    servidorDaPorta = soATrava.listen(0);
    porta = await getBaseUrl(servidorDaPorta);

    ({ tenantId: org, userId: autor } = await novaOrganizacao(h, "trava-area"));
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    const diaria = await admin.serviceCatalog.create({ data: { tenant_id: org, name: "Diaria" } });
    perfil = (await admin.jurisdictionProfile.create({
      data: {
        tenant_id: org, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS",
        daily_service_catalog_id: diaria.id, release_requirements: [],
      },
    })).id;
    const remocao = await admin.serviceCatalog.create({ data: { tenant_id: org, name: "Remocao", custody_profile_id: perfil } });
    const tabela = await admin.priceTable.create({ data: { tenant_id: org, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    for (const [servico, preco, cobranca] of [[remocao.id, "210.00", "AMOUNT"], [diaria.id, "40.00", "DAILY"]] as const) {
      await admin.tariff.create({
        data: {
          tenant_id: org, price_table_id: tabela.id, service_catalog_id: servico, name: null, unit_price: preco, currency: "BRL",
          origin: "test", status: "active", is_active: true, billing_mode: cobranca,
        },
      });
    }
    // Criar pessoa pela tela usa o papel GLOBAL; num banco só migrado ele não existe.
    for (const key of ["tenant_admin", "operator"]) {
      const papel = await ensureSharedGlobalRole(admin, { key });
      if (papel.created) h.createdGlobalRoleIds.push(papel.id);
    }
    await admin.vehicleType.create({ data: { tenant_id: org, name: "Automovel", category: "CAR" } });
    a = await novoLocal("A");
    b = await novoLocal("B");
    restritos["só do pátio A"] = await pessoa("admin-patio", "tenant_admin", PERMISSION_CATALOG, { tipo: "YARD", id: a.patio });
    restritos["só da filial A"] = await pessoa("admin-filial", "tenant_admin", PERMISSION_CATALOG, { tipo: "BRANCH", id: a.filial });
    restritos["sem pátio"] = await pessoa("auditor-sem-patio", "auditor", PERMISSION_CATALOG);
    amplo = await pessoa("admin-amplo", "tenant_admin", PERMISSION_CATALOG, { tipo: "ORGANIZATION" });
  });

  after(async () => {
    servidorDaPorta?.close();
    if (h) await desmontarSessaoReal(h);
    rmSync(pastaDeFotos, { recursive: true, force: true });
  });

  test("T-M0507 T-07 HTTP PDF e prévia separam os pátios da sessão", async () => {
    for (const local of [a, b]) {
      await admin.$executeRaw`INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at)
        VALUES (${org}::uuid, ${local.processo}::uuid, 'COMPLEMENTARY_EDICT', 'DUE', '2026-11-15T12:00:00Z'::timestamptz)`;
    }
    const path = "/reports/notification-edicts/monthly?month=2026-11";
    for (const { pessoa, placas } of [
      { pessoa: restritos["só do pátio A"]!, placas: [a.sinal] },
      { pessoa: amplo, placas: [a.sinal, b.sinal] },
    ]) {
      const previa = await chamar(pessoa, "GET", path);
      assert.equal(previa.status, 200, previa.texto);
      const data = previa.corpo.data as Parameters<typeof renderNoticeEdictPdf>[0] & { conferenceMark: string };
      assert.deepEqual(data.items.map((item) => item.plate), placas);
      assert.equal(data.totalRecords, placas.length);
      assert.ok(data.items.every((item) => item.creditor === "não se aplica"));

      const pdf = await fetch(`${h!.baseUrl}/api/v1/reports/notification-edicts/monthly/pdf?month=2026-11&conference_mark=${data.conferenceMark}`, {
        headers: pessoa.headers,
      });
      assert.equal(pdf.status, 200);
      assert.equal(pdf.headers.get("content-type"), "application/pdf");
      assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), renderNoticeEdictPdf(data));
    }
  });

  test("T-23 cada área trancada recusa quem é restrito e aceita a empresa inteira", async (t) => {
    const fechadas = areas.YARD_AREAS.filter((linha) => linha.class === "FECHADA");
    // Piso contra lista esvaziada. Eram 168; títulos e cheques (20 rotas) passaram a SEPARA, depois senhas, sessões e trilha (6) e a elegibilidade do leilão (1): restaram 141.
    // Criar e anular reapresentação (POST .../presentations e .../presentations/:presentationId/void) passaram a SEPARA, com o recorte por pátio provado abaixo: restam 139.
    // Orçamentos de serviço (11 rotas) passaram a SEPARA, com o recorte provado em b-seg-orcamento-estoque-patio-db: restam 128.
    // O trem E somou 3 rotas fechadas de credenciais externas. O trem F separou GET/POST /tariffs e GET/PATCH /tariffs/:tariffId,
    // com leitura e escrita por filial provadas em b-seg-recorte-f02b-tariffs-db.
    // O trem I chegou a 130. O vagão B4 do trem J passou dez rotas de leitura/configuração e
    // a liquidação de comissões para SEPARA, com provas em n7-alvob4-comissao-leitura-db e
    // b-seg-usuario-alvo-comissao-dinheiro-db.
    // Restavam 119. O recorte do leilão por pátio (87cfbd555) passou quatro rotas para SEPARA, com a sessão real provada em
    // n9-leilao-um-patio-db: GET /auction-events, GET /auction-events/:eventId, GET /auction-events/:eventId/eligible e
    // POST /auction-events/:eventId/lots. Criar, editar e cancelar evento seguem trancados.
    const leilao = (classe: string) => areas.YARD_AREAS
      .filter((linha) => linha.class === classe && /^\/auction-events(\/:eventId(\/(eligible|lots|cancel))?)?$/.test(linha.pattern))
      .map((linha) => `${linha.method} ${linha.pattern}`).sort();
    assert.deepEqual(leilao("SEPARA"), [
      "GET /auction-events", "GET /auction-events/:eventId", "GET /auction-events/:eventId/eligible",
      "GET /auction-events/:eventId/lots", "POST /auction-events/:eventId/lots",
    ]);
    assert.deepEqual(leilao("FECHADA"), ["PATCH /auction-events/:eventId", "POST /auction-events", "POST /auction-events/:eventId/cancel"]);
    // F10c: concluir o pátio em espera exige alcance da organização inteira.
    const concluirPatio = fechadas.find((linha) => linha.method === "POST" && linha.pattern === "/legacy-import/holds/:issueId/complete");
    assert.equal(concluirPatio?.area, "importacao-do-antigo");
    // A carga por pátio grava na organização inteira e fica na mesma área trancada.
    const cargaPorPatio = fechadas.find((linha) => linha.method === "POST" && linha.pattern === "/legacy-import/run");
    assert.equal(cargaPorPatio?.area, "importacao-do-antigo");
    const patiosDaConta = fechadas.find((linha) => linha.method === "PUT" && linha.pattern === "/financial-accounts/:financialAccountId/yards");
    assert.equal(patiosDaConta?.area, "financeiro");
    const reativacao = fechadas
      .filter((linha) => linha.area === "importacao-do-antigo" && linha.pattern.startsWith("/legacy-import/user-reactivation"))
      .map((linha) => `${linha.method} ${linha.pattern}`).sort();
    assert.deepEqual(reativacao, [
      "GET /legacy-import/user-reactivation-acceptance/:batchId",
      "GET /legacy-import/user-reactivations",
      "GET /legacy-import/user-reactivations/:reconciliationId",
      "POST /legacy-import/user-reactivations/:reconciliationId/approve",
      "POST /legacy-import/user-reactivations/:reconciliationId/resend-invitation",
    ]);
    const revisaoFrota = fechadas
      .filter((linha) => linha.area === "valores-da-os-e-da-frota" && linha.pattern.endsWith("/payable-review"))
      .map((linha) => `${linha.method} ${linha.pattern}`).sort();
    assert.deepEqual(revisaoFrota, [
      "GET /fines/payable-review",
      "GET /fuel-logs/payable-review",
      "GET /maintenance-orders/payable-review",
      "POST /fines/payable-review",
      "POST /fuel-logs/payable-review",
      "POST /maintenance-orders/payable-review",
    ]);
    // Emitir a chave de aviso do provedor é ato da organização inteira, como o resto das credenciais externas.
    assert.equal(fechadas.filter((linha) => linha.method === "POST" && linha.pattern === "/provider-connections/:connectionId/webhook-key").length, 1);
    const rotasAd = [
      ["GET /legacy-import/rollback/current", "importacao-do-antigo"],
      ["POST /legacy-import/batches/:batchId/rollback/requests", "importacao-do-antigo"],
      ["POST /legacy-import/batches/:batchId/rollback/:rollbackId/approvals", "importacao-do-antigo"],
      ["POST /legacy-import/batches/:batchId/rollback/:rollbackId/authorize-legacy-reopen", "importacao-do-antigo"],
      ["POST /legacy-import/batches/:batchId/rollback/:rollbackId/confirm-legacy-reopen", "importacao-do-antigo"],
      ["POST /legacy-import/batches/:batchId/rollback/:rollbackId/finalize-before-open", "importacao-do-antigo"],
      ["POST /legacy-import/batches/:batchId/rollback/:rollbackId/freeze-after-open", "importacao-do-antigo"],
      ["POST /legacy-import/batches/:batchId/rollback/:rollbackId/capture-after-open", "importacao-do-antigo"],
      ["POST /legacy-import/batches/:batchId/rollback/:rollbackId/events/:eventId/confirm-reentry", "importacao-do-antigo"],
      ["POST /legacy-import/batches/:batchId/rollback/:rollbackId/finalize-after-open", "importacao-do-antigo"],
      ["GET /provider-change-confirmers", "provedores-de-pagamento-e-nota"],
      ["POST /provider-change-confirmers", "provedores-de-pagamento-e-nota"],
      ["POST /provider-change-confirmers/:confirmerId/revoke", "provedores-de-pagamento-e-nota"],
    ] as const;
    // O trem AF somou o cartão de frota, que é da organização inteira. A conta a pagar do seguro saiu desta lista: ver abaixo.
    const rotasAf = [
      ["POST /fleet-cards", "financeiro"],
      ["PATCH /fleet-cards/:fleetCardId", "financeiro"],
    ] as const;
    // Eram 153. As sete rotas da conta a pagar do seguro passaram a SEPARA, com o recorte por pátio provado em d01-frotacert-db.
    assert.equal(fechadas.length, 146);
    const contaDoSeguro = areas.YARD_AREAS
      .filter((linha) => /^\/insurance-policies\/(payable-review|:id\/payable(\/.*)?)$/.test(linha.pattern));
    assert.deepEqual(contaDoSeguro.map((linha) => `${linha.method} ${linha.pattern}`).sort(), [
      "DELETE /insurance-policies/:id/payable",
      "GET /insurance-policies/:id/payable",
      "GET /insurance-policies/:id/payable/installments",
      "GET /insurance-policies/:id/payable/installments/preview",
      "GET /insurance-policies/payable-review",
      "POST /insurance-policies/:id/payable",
      "POST /insurance-policies/:id/payable/installments",
    ]);
    for (const linha of contaDoSeguro) {
      assert.deepEqual(
        { class: linha.class, area: linha.area, evidence: linha.evidence },
        { class: "SEPARA", area: "seguros-por-patio", evidence: "tests/d01-frotacert-db.test.ts" },
        `${linha.method} ${linha.pattern}`,
      );
    }
    for (const [rota, area] of [...rotasAd, ...rotasAf]) {
      assert.deepEqual(fechadas.filter((linha) => `${linha.method} ${linha.pattern}` === rota).map((linha) => linha.area), [area], rota);
    }

    await t.test("toda rota trancada dá a mesma recusa a pátio, filial e sem pátio, exista ou não o recurso, e nada é gravado", async () => {
      const antes = await retrato();
      const erros: string[] = [];
      for (const [nome, quem] of Object.entries(restritos)) {
        for (const linha of fechadas) {
          for (const local of linha.pattern.includes(":") ? [b, a] : [b]) {
            // Bastam poucos erros para reprovar: um pedido que passa da trava atravessa o app inteiro e custa segundos.
            if (erros.length >= 5) break;
            const resposta = await chamar(quem, linha.method, preencher(linha, local), linha.method === "GET" ? undefined : {});
            if (resposta.status !== 403 || resposta.texto !== JSON.stringify(RECUSA)) {
              erros.push(`${nome} · ${linha.method} ${linha.pattern}: ${resposta.status} ${resposta.texto.slice(0, 160)}`);
            }
          }
        }
      }
      assert.deepEqual(erros, []);
      assert.deepEqual(await retrato(), antes);
    });

    await t.test("cancelar o leilão da filial B: recusado, a situação fica igual; a empresa inteira cancela", async () => {
      const situacao = async () => ((await admin.$queryRawUnsafe(`SELECT status FROM auction_events WHERE id = $1::uuid`, b.evento)) as Json[])[0]!.status;
      const antes = await situacao();
      const corpo = { reason: "motivo do teste", expectedVersion: 1, client_action_id: randomUUID() };
      for (const quem of Object.values(restritos)) {
        assert.deepEqual((await chamar(quem, "POST", `/auction-events/${b.evento}/cancel`, corpo)).corpo, RECUSA);
      }
      assert.equal(await situacao(), antes);
      const feito = await chamar(amplo, "POST", `/auction-events/${b.evento}/cancel`, corpo);
      assert.equal(feito.status, 200, feito.texto);
      assert.notEqual(await situacao(), antes);
    });

    await t.test("títulos: sem pátio não lê nenhum; a empresa inteira lê", async () => {
      await admin.financialTitle.create({
        data: { tenant_id: org, direction: "receivable", party_type: "other", party_name: `Pessoa ${b.sinal}`, amount: 500, due_date: new Date(), competencia: "2026-12" },
      });
      for (const quem of Object.values(restritos)) {
        const lista = await chamar(quem, "GET", "/financial-titles?direction=receivable");
        assert.deepEqual([lista.status, lista.corpo.pagination?.total], [200, 0], lista.texto); // recorta pelo pátio do título
        assert.ok(!lista.texto.includes(b.sinal));
      }
      const lista = await chamar(amplo, "GET", "/financial-titles?direction=receivable");
      assert.equal(lista.status, 200, lista.texto);
      assert.ok(lista.texto.includes(b.sinal));
    });

    await t.test("maiúscula, barra final e HEAD também são recusados; texto codificado e barra repetida não abrem", async () => {
      const quem = restritos["só do pátio A"]!;
      for (const [metodo, caminho] of [
        ["GET", "/FINANCIAL-SUMMARY"],
        ["GET", "/financial-summary/"],
        ["GET", "/FINANCIAL-TITLES/NEXT-DOCUMENT/"],
        ["POST", `/AUCTION-EVENTS/${b.evento}/CANCEL/`],
      ] as const) {
        assert.deepEqual((await chamar(quem, metodo, caminho, metodo === "POST" ? {} : undefined)).corpo, RECUSA, caminho);
      }
      assert.equal((await chamar(quem, "HEAD", "/financial-summary")).status, 403);
      for (const [metodo, caminho] of [
        ["GET", "/financial-summ%61ry"],
        ["GET", "//financial-summary"],
        ["GET", "/%66inancial-summary"],
        ["POST", `/auction-events//${b.evento}/cancel`],
        ["POST", `/auction-%65vents/${b.evento}/cancel`],
      ] as const) {
        const resposta = await chamar(quem, metodo, caminho, metodo === "POST" ? {} : undefined);
        assert.ok(resposta.status === 403 || resposta.status === 404, `${metodo} ${caminho}: ${resposta.status}`);
      }
    });

    await t.test("falha ao ler o alcance: 503, e o pedido não passa", async () => {
      const { createYardAreaGate } = await import("../src/modules/navigation/yard-area-gate.middleware.js");
      const global = globalThis as { prisma?: unknown };
      const original = global.prisma;
      let passou = false;
      let status = 0;
      let corpo: Json = {};
      const resposta = {
        status(codigo: number) { status = codigo; return this; },
        json(valor: Json) { corpo = valor; return this; },
      };
      global.prisma = { $transaction: async () => { throw new Error("banco fora"); } };
      try {
        const pedido = { method: "GET", baseUrl: "/api/v1", path: "/financial-summary", actor: { tenantId: org, userId: amplo.userId } };
        await createYardAreaGate()(pedido as never, resposta as never, () => { passou = true; });
      } finally {
        global.prisma = original;
      }
      assert.deepEqual([status, corpo.error?.reason, passou], [503, "access_scope_unavailable", false]);
    });

    await t.test("a empresa inteira passa pela trava em toda rota trancada", async () => {
      for (const linha of fechadas) assert.equal((await naPorta(amplo, linha)).status, 204, `${linha.method} ${linha.pattern}`);
    });
  });

  test("T-23b as outras áreas não recebem a recusa, e o pátio B responde como o inexistente onde a área já separa", async (t) => {
    const outras = areas.YARD_AREAS.filter((linha) => linha.class !== "FECHADA" && linha.class !== "FORA_DA_TRAVA");

    await t.test("nenhuma rota SEPARA, DA_ORGANIZACAO ou ABERTA é recusada pela trava a quem é restrito", async () => {
      for (const [nome, quem] of Object.entries(restritos)) {
        for (const linha of outras) assert.equal((await naPorta(quem, linha)).status, 204, `${nome} · ${linha.method} ${linha.pattern}`);
      }
    });

    await t.test("criar e anular reapresentação respeita o pátio da sessão", async () => {
      const quem = restritos["só do pátio A"]!;
      await admin.impoundRelease.updateMany({ where: { tenant_id: org, process_id: a.processo }, data: { kind: "FOR_REPAIR", status: "AUTHORIZED", repair_deadline: new Date("2027-01-10T12:00:00Z") } });
      const provas = new Map<string, string>();
      for (const local of [a, b]) {
        const prova = await admin.attachment.create({ data: { tenant_id: org, entity_type: "impound_presentation", entity_id: local.apresentacao, file_url: "https://example.invalid/comprovante", metadata: {} } });
        provas.set(local.processo, prova.id);
      }
      const criar = (local: Local) => chamar(quem, "POST", `/impound-processes/${local.processo}/presentations`);
      const anular = (local: Local) => chamar(quem, "POST", `/impound-processes/${local.processo}/presentations/${local.apresentacao}/void`, { reason: "Correção de registro", proofId: provas.get(local.processo), expected_version: 1, occurredAt: new Date().toISOString() });
      assert.equal((await criar(b)).status, 404);
      assert.equal((await anular(b)).status, 404);
      const criada = await criar(a);
      assert.equal(criada.status, 201, criada.texto);
      const anulada = await anular(a);
      assert.equal(anulada.status, 200, anulada.texto);
    });
    await t.test("áreas provadas aqui (apresentações e equipes): recurso do pátio B = inexistente, e nenhuma leitura o traz", async () => {
      const quem = restritos["só do pátio A"]!;
      const erros: string[] = [];
      let comparadas = 0;
      for (const linha of outras.filter((item) => item.evidence === ESTE_ARQUIVO)) {
        const corpo = linha.method === "GET" ? undefined : linha.pattern.endsWith("/presentations/:presentationId/void") ? { reason: "Correção de registro", proofId: randomUUID(), occurredAt: new Date().toISOString() } : {};
        const deB = await chamar(quem, linha.method, preencher(linha, b), corpo);
        if (linha.method === "GET" && [b.sinal, b.processo, b.patio].some((marca) => deB.texto.includes(marca))) {
          erros.push(`mostra o pátio B · ${linha.pattern}: ${deB.texto.slice(0, 200)}`);
        }
        if (!/:(processId|yardId|areaId|spotId|teamId|priceTableId|eventId)/.test(linha.pattern)) continue;
        const inexistente = await chamar(quem, linha.method, preencher(linha), corpo);
        comparadas += 1;
        if (deB.status < 400 || deB.status !== inexistente.status || motivo(deB) !== motivo(inexistente)) {
          erros.push(`${linha.method} ${linha.pattern}: B ${deB.status} ${motivo(deB)} × inexistente ${inexistente.status} ${motivo(inexistente)}`);
        }
      }
      assert.ok(comparadas >= 6, `rotas comparadas: ${comparadas}`);
      assert.deepEqual(erros, []);
      // Controle: a mesma pessoa abre o que é do pátio dela, e a lista de apresentações traz a de A.
      assert.equal((await chamar(quem, "GET", `/impound-processes/${a.processo}`)).status, 200);
      const apresentacoes = await chamar(quem, "GET", "/impound-presentations");
      assert.equal(apresentacoes.status, 200, apresentacoes.texto);
      assert.ok(apresentacoes.texto.includes(a.processo), apresentacoes.texto);
      const detalhe = `/impound-processes/${a.processo}/presentations/${a.apresentacao}`;
      for (const caminho of [detalhe, `${detalhe}/history`]) {
        const resposta = await chamar(quem, "GET", caminho);
        assert.equal(resposta.status, 200, resposta.texto);
        assert.equal(resposta.corpo.data?.id, a.apresentacao);
      }
    });
  });

  type Turno = { readonly quem: Pessoa; readonly autoriza: Pessoa; readonly despacha: Pessoa; readonly reboqueDeTerceiro: boolean };

  test("T-23c o balcão inteiro passa com pessoa de um pátio só: entrada, vistoria, diárias, liberação, quitação, saída e OS", async (t) => {
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const doPatioA = (nome: string, papel: string) =>
      pessoa(nome, papel, (ROLE_PERMISSIONS as Record<string, readonly string[]>)[papel]!, { tipo: "YARD", id: a.patio });
    const gestor = await doPatioA("gestor-a", "manager");
    const supervisor = await doPatioA("supervisor-a", "legacy_yard_supervisor");
    const operador = await doPatioA("operador-a", "operator");
    const tecnico = await cadastrar("tecnico-a", "field_technician", ROLE_PERMISSIONS.field_technician, { tipo: "YARD", id: a.patio });
    await admin.$executeRawUnsafe(`INSERT INTO operator_profiles (tenant_id, user_id) VALUES ($1::uuid, $2::uuid)`, org, tecnico.userId);

    const passo = async (quem: Pessoa, metodo: string, caminho: string, corpo?: Json | FormData): Promise<Json> => {
      const versioned = metodo === "POST" && /^(\/impound-processes\/[^/]+\/release)\/(?:recipient|transport|consume)$/.exec(caminho);
      if (versioned) {
        const current = await chamar(quem, "GET", versioned[1]!);
        const version = current.corpo.data?.version;
        if (current.status !== 200 || typeof version !== "string") throw new Error(`Falha lendo versão: ${current.status}`);
        corpo = { ...(corpo as Json), expected_version: version };
      }
      const resposta = await chamar(quem, metodo, caminho, corpo);
      assert.notEqual(motivo(resposta), MOTIVO, `${metodo} ${caminho} trancou o balcão`);
      assert.ok(resposta.status >= 200 && resposta.status < 300, `${metodo} ${caminho}: ${resposta.status} ${resposta.texto}`);
      return (resposta.corpo.data ?? resposta.corpo) as Json;
    };

    async function balcao({ quem, autoriza, despacha, reboqueDeTerceiro }: Turno, placa: string): Promise<void> {
      // Entrada, com o que as leituras da tela devolvem.
      const opcoes = await passo(quem, "GET", "/impound-processes/entry-options");
      assert.deepEqual(opcoes.yards.map((patio: Json) => patio.id), [a.patio], "só o pátio da pessoa");
      await passo(quem, "GET", `/impound-processes/branch-options?yard_id=${a.patio}`);
      const consulta = new URLSearchParams({ profile_id: opcoes.profiles[0].id, yard_id: a.patio, vehicle_type_id: opcoes.vehicleTypes[0].id });
      const [item] = (await passo(quem, "GET", `/impound-processes/entry-charge-suggestion?${consulta}`)).items as Json[];
      const aberto = await passo(quem, "POST", "/impound-processes", {
        profile_id: opcoes.profiles[0].id, yard_id: a.patio, vehicle_type_id: opcoes.vehicleTypes[0].id, origin_authority: "Autoridade de teste",
        vehicle_plate: placa, owner_name: "Proprietario de teste", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Prata", removal_document_number: `REM-${placa}`,
        charge_items: [{ tariff_id: item!.tariffId, service_catalog_id: item!.serviceCatalogId, kind: item!.kind, quantity: item!.quantity }],
      });
      const processo = `/impound-processes/${((aberto.process ?? aberto) as Json).id as string}`;

      // Vistoria de entrada.
      await passo(quem, "POST", `${processo}/transitions`, { to: "RECEPTION" });
      await passo(quem, "PUT", `${processo}/inspection`, { inspected_at: new Date().toISOString(), expected_draft_revision: "vistoria-nova" });
      const vista = (await chamar(quem, "GET", `${processo}/inspection`)).corpo;
      let revisao = vista.draftRevision as string;
      for (const campo of [
        { bodywork_state: "Sem avarias aparentes" }, { paint_state: "Sem riscos aparentes" }, { tires_state: "Em bom estado" },
        { internal_objects: "Nenhum" }, { missing_equipment: "Nenhum" },
      ]) {
        revisao = (await passo(quem, "PUT", `${processo}/inspection`, { ...campo, expected_draft_revision: revisao })).draftRevision;
      }
      for (const posicao of vista.requiredSets as string[]) {
        const foto = new FormData();
        foto.set("stage", "ENTRY");
        foto.set("position", posicao);
        foto.set("client_action_id", randomUUID());
        foto.set("file", new Blob([JPEG_BYTES], { type: "image/jpeg" }), "foto.jpg");
        await passo(quem, "POST", `${processo}/inspection/photos`, foto);
      }
      await passo(quem, "POST", `${processo}/inspection/complete`, {});
      await passo(quem, "POST", `${processo}/reception-documents/confirm`, { paper: ["trv"], version: 0 });
      await passo(quem, "POST", `${processo}/transitions`, { to: "ACTIVE_CUSTODY" });

      // Diárias: 3 dias de pátio (única data ajustada direto no banco); abrir a liberação fecha a conta.
      await admin.$executeRawUnsafe(`UPDATE impound_processes SET entered_at = entered_at - interval '3 days' WHERE tenant_id = $1::uuid AND vehicle_plate = $2`, org, placa);
      await passo(quem, "GET", `${processo}/charges`);

      // Liberação. O reboque de terceiro está sem validade, e quem atende a informa ali.
      await passo(quem, "POST", `${processo}/release/start`, { ...recipientForStart, recipient_name: "Pessoa que retira" });
      await passo(quem, "POST", `${processo}/release/recipient`, { recipient_name: "Pessoa que retira", recipient_phone: "11987654321", recipient_street: "Rua Um" });
      if (reboqueDeTerceiro) {
        const placaDoReboque = "RBQ1A23";
        // O reboque é de um prestador que atende o pátio A: é por ele que quem é do pátio o enxerga.
        const prestador = await admin.supplier.create({ data: { tenant_id: org, name: "Prestador do pátio A" } });
        await admin.supplierAccessScope.create({ data: { tenant_id: org, supplier_id: prestador.id, scope_type: "YARD", yard_id: a.patio, created_by: autor, updated_by: autor } });
        const { id } = await admin.providerVehicle.create({ data: { tenant_id: org, supplier_id: prestador.id, plate: placaDoReboque, kind: "RAMPA" } });
        // Decisão do dono de 12/12 ("vê, mas não edita"): o reboque sem filial é da organização, e quem só tem o pátio
        // não muda a validade dele; quem tem a organização inteira a informa, e o balcão segue.
        const validade = { authorized_until: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + 5 * 86_400_000)) };
        const doPatio = await chamar(quem, "PATCH", `/provider-vehicles/${id}`, validade);
        assert.deepEqual([doPatio.status, motivo(doPatio)], [403, "branch_scope_forbidden"], doPatio.texto);
        await passo(amplo, "PATCH", `/provider-vehicles/${id}`, validade);
        await passo(quem, "GET", `${processo}/release/carrier-check?plate=${placaDoReboque}`);
        await passo(quem, "POST", `${processo}/release/transport`, { transport_mode: "THIRD_PARTY", carrier_plate: placaDoReboque });
      } else {
        await passo(quem, "POST", `${processo}/release/transport`, { transport_mode: "CONVENIADO" });
      }
      // Quem autoriza anexa o documento desta saída (B-SUPERVISOR-AUTORIZA-SAIDA); sem ele, 422.
      const semDocumento = await chamar(autoriza, "POST", `${processo}/release/approve`, { authority_reference: "AUT-1" });
      assert.deepEqual([semDocumento.status, motivo(semDocumento)], [422, "release_document_required"], semDocumento.texto);
      const oficio = new FormData();
      oficio.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "oficio.pdf");
      oficio.set("entity_type", "custody_document");
      oficio.set("entity_id", processo.split("/").at(-1)!);
      oficio.set("document_type", "oficio");
      const documento = await passo(autoriza, "POST", "/attachments", oficio);
      const noOutroPatio = await chamar(autoriza, "POST", `/impound-processes/${b.processo}/release/approve`, { authority_reference: "AUT-1", document_id: documento.id });
      assert.deepEqual([noOutroPatio.status, motivo(noOutroPatio)], [404, "process_not_found"], noOutroPatio.texto);
      await passo(autoriza, "POST", `${processo}/release/approve`, { authority_reference: "AUT-1", document_id: documento.id });
      for (const leitura of ["", "/events", "/release", "/charge-comments", "/settlement-receipts", "/auction", "/notifications", "/custody-history", "/legal-restrictions"]) {
        await passo(quem, "GET", `${processo}${leitura}`);
      }

      // Quitação e recibo.
      const guia = await passo(quem, "GET", `${processo}/charges/statement`);
      const cobrancas = (await chamar(quem, "GET", `${processo}/charges`)).texto;
      assert.ok((cobrancas.match(/"kind":"DAILY"/g) ?? []).length >= 3, `as diárias entraram na conta: ${cobrancas}`);
      await passo(quem, "POST", `${processo}/charges/settle`, { client_action_id: randomUUID(), amount: guia.balance, payment_method: "pix", account_id: a.conta });
      const recibos = (await chamar(quem, "GET", `${processo}/settlement-receipts`)).corpo;
      assert.equal((recibos.data as Json[]).length, 1, "um recibo");
      await passo(quem, "GET", `${processo}/release/term`);
      const saida = await passo(quem, "POST", `${processo}/release/consume`, {});
      assert.ok(JSON.stringify(saida).includes("COMPLETED"), JSON.stringify(saida));

      // Caixa: a rota chega em outro PR; o caminho dela já não é trancado pela área.
      for (const [metodo, caminho] of [
        ["GET", "/financial-cash-sessions/current"],
        ["POST", "/financial-cash-sessions/open"],
        ["POST", `/financial-cash-sessions/${randomUUID()}/close`],
      ] as const) {
        assert.notEqual(motivo(await chamar(quem, metodo, caminho, metodo === "GET" ? undefined : {})), MOTIVO, caminho);
      }

      // OS: criar, ver as listas da tela, alocar e despachar.
      const os = await passo(gestor, "POST", "/work-orders", { service_details: { is_vehicle: false }, title: `OS ${placa}` });
      await admin.$executeRawUnsafe(`UPDATE work_orders SET authority_unit_id = $1::uuid WHERE id = $2::uuid`, a.unidade, os.id);
      for (const caminho of ["/work-orders", `/work-orders/${os.id}`, "/teams", "/operator-profiles", "/customers", "/service-catalog", "/tenant/checklists", "/operations/dispatches"]) {
        await passo(gestor, "GET", caminho);
      }
      for (const alguem of [gestor, operador]) {
        assert.notEqual(motivo(await chamar(alguem, "GET", "/work-orders/vehicle-options")), MOTIVO, "a lista de veículos da OS não nasce trancada");
      }
      await passo(gestor, "POST", `/work-orders/${os.id}/assign`, { userId: tecnico.userId });
      await passo(despacha, "POST", "/operations/dispatches", { workOrderId: os.id, operatorUserId: tecnico.userId, status: "assigned" });
    }

    await t.test("o gestor do pátio faz tudo sozinho", () => balcao({ quem: gestor, autoriza: gestor, despacha: gestor, reboqueDeTerceiro: false }, "BAL1A01"));
    await t.test("o supervisor atende, o gestor autoriza e o operador despacha", () =>
      balcao({ quem: supervisor, autoriza: gestor, despacha: operador, reboqueDeTerceiro: true }, "BAL1A02"));
    await t.test("o supervisor de um pátio atende e autoriza sozinho, só no pátio dele", () =>
      balcao({ quem: supervisor, autoriza: supervisor, despacha: operador, reboqueDeTerceiro: false }, "BAL1A03"));
  });

  test("T-25 administrador restrito não cria nem redefine pessoa de outro pátio", async (t) => {
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const deB = await pessoa("pessoa-b", "operator", ROLE_PERMISSIONS.operator, { tipo: "YARD", id: b.patio });
    const deA = await cadastrar("pessoa-a", "operator", ROLE_PERMISSIONS.operator, { tipo: "YARD", id: a.patio });
    const acoes = (rotulo: string): ReadonlyArray<readonly [string, string, string, Json]> => [
      ["criar com a filial B", "POST", "/users", { name: "Pessoa nova", email: `nova-${rotulo}-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"], branchIds: [b.filial], scopes: [{ scope_type: "BRANCH", resource_id: b.filial }] }],
      ["dar acesso", "POST", "/users/access-grants", { name: "Pessoa com acesso", email: `acesso-${rotulo}-${tag}@example.com`, cpf: cpfDeTeste() }],
      ["editar", "PATCH", `/users/${deB.userId}`, { name: "Nome trocado" }],
      ["liberar uma tela", "POST", `/users/${deB.userId}/permission-grants`, { permission: "customers:read", effect: "allow", reason: "motivo do teste", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }],
      ["redefinir a senha", "POST", `/auth/users/${deB.userId}/reset-password`, {}],
      ["redefinir o 2º fator", "POST", `/auth/users/${deB.userId}/reset-second-factor`, {}],
    ];
    const contas = async () => ((await admin.$queryRawUnsafe(
      `SELECT (SELECT count(*)::int FROM users WHERE tenant_id = $1::uuid) AS pessoas,
              (SELECT md5(string_agg(c::text, '|' ORDER BY c::text)) FROM local_auth_credentials c WHERE tenant_id = $1::uuid) AS senhas,
              (SELECT count(*)::int FROM auth_sessions WHERE tenant_id = $1::uuid AND revoked_at IS NULL) AS sessoes,
              (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1::uuid) AS auditoria`,
      org,
    )) as Json[])[0]!;

    // Editar e liberar tela já separam por pátio (B-USUARIOS-POR-PATIO): a pessoa de B responde como a inexistente. As
    // duas redefinições também (B-SEG-USUARIO-ALVO). Liberar tela pede o perfil de administrador, que "sem pátio" não tem.
    await t.test("as seis ações são recusadas ao restrito, e pessoas, senhas, sessões e auditoria ficam iguais", async () => {
      const antesContas = await contas();
      const antes = await retrato();
      for (const [nome, quem] of Object.entries(restritos)) {
        for (const [acao, metodo, caminho, corpo] of acoes("restrito")) {
          const resposta = await chamar(quem, metodo, caminho, corpo);
          if (acao === "editar" || (acao === "liberar uma tela" && nome !== "sem pátio")) {
            assert.deepEqual([resposta.status, motivo(resposta)], [404, "user_not_found"], `${nome} · ${acao}`);
          } else if (acao === "liberar uma tela") {
            assert.equal(resposta.status, 403, `${nome} · ${acao}`);
          } else if (acao === "criar com a filial B") {
            // Plano B-USUARIOS-POR-PATIO §4: criar já separa por pátio; a filial B é recusada a quem não a alcança.
            assert.deepEqual([resposta.status, motivo(resposta)], [403, "scope_not_grantable"], `${nome} · ${acao}`);
          } else if (acao === "dar acesso") {
            // Dar acesso já separa por pátio: com e-mail novo, quem tem pátio chega ao serviço (e-mail sem login no grupo) e
            // quem não tem pátio nem posição para dar perfil é recusado antes. Nada é gravado (contagens abaixo). O 422 de dar
            // acesso sem pátio, com login existente, está em b-usuarios-criar-com-patio-db (T-16).
            assert.deepEqual([resposta.status, motivo(resposta)], nome === "sem pátio" ? [403, "role_not_assignable"] : [404, "login_not_found_in_group"], `${nome} · ${acao}`);
          } else assert.deepEqual([resposta.status, motivo(resposta)], [404, "user_not_found"], `${nome} · ${acao}`);
        }
      }
      const depoisContas = await contas();
      // "Liberar tela" do auditor "sem pátio" agora é recusada pela conferência de perfil (SEPARA + requireRole), que
      // registra uma auditoria de permissão negada; nada mais pode mudar: pessoas, senhas e sessões ficam iguais.
      assert.deepEqual(
        { pessoas: depoisContas.pessoas, senhas: depoisContas.senhas, sessoes: depoisContas.sessoes },
        { pessoas: antesContas.pessoas, senhas: antesContas.senhas, sessoes: antesContas.sessoes },
      );
      assert.equal(depoisContas.auditoria, antesContas.auditoria + 1, "só a recusa da liberação ao auditor registra auditoria");

      const depois = await retrato();
      const { audit_logs: _antesAudit, ...antesResto } = antes;
      const { audit_logs: _depoisAudit, ...depoisResto } = depois;
      assert.deepEqual(depoisResto, antesResto, "nenhuma outra tabela muda");
      assert.notEqual(depois.audit_logs, antes.audit_logs, "a auditoria registra a recusa da liberação");
      assert.equal((await chamar(deB, "GET", "/me")).status, 200, "a sessão da pessoa de B segue viva");
    });

    await t.test("administrador sem alcance gravado vale como empresa inteira; com pátio ou filial gravados, ou sem o perfil no banco, não", async () => {
      // B-USUARIOS-POR-PATIO F2 (D-DONO-2312-ADMINISTRADOR-SO-NASCE-COM-CRITERIO): o segundo administrador NÃO nasce
      // mais sem critério — a tela o cria já com a empresa inteira. O "sem alcance gravado vale empresa inteira" de
      // LEITURA segue valendo para quem já está sem linha (logo abaixo, via `pessoa`), mas a CRIAÇÃO exige o alcance.
      const criado = await chamar(amplo, "POST", "/users", { name: "Segundo administrador", email: `segundo-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["tenant_admin"], scopes: [{ scope_type: "ORGANIZATION", resource_id: null }] });
      assert.equal(criado.status, 201, criado.texto);
      const linhas = (userId: string) => admin.userAccessScope.count({ where: { tenant_id: org, user_id: userId } });
      assert.equal(await linhas(criado.corpo.data.id), 1, "o segundo administrador nasce COM o alcance de empresa inteira");

      const segundo = await pessoa("segundo-admin", "tenant_admin", []);
      assert.equal(await linhas(segundo.userId), 0);
      for (const caminho of ["/users", "/sessions", "/audit-events", "/financial-titles?direction=receivable", "/auction-events"]) {
        const resposta = await chamar(segundo, "GET", caminho);
        assert.equal(resposta.status, 200, `${caminho}: ${resposta.texto}`);
      }
      const nova = await chamar(segundo, "POST", "/users", { name: "Criada pelo segundo", email: `criada-segundo-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"], scopes: [{ scope_type: "ORGANIZATION", resource_id: null }] });
      assert.equal(nova.status, 201, nova.texto);
      const senha = await chamar(segundo, "POST", `/auth/users/${nova.corpo.data.id}/reset-password`, {});
      assert.equal(senha.status, 200, senha.texto);

      // Perfil somado (administrador + operador) e administrador criado antes desta regra: também sem linha, também inteiros.
      const somado = await pessoa("admin-somado", "tenant_admin", []);
      await cadastrar("operador-somado", "operator", ROLE_PERMISSIONS.operator);
      const operador = await admin.role.findFirstOrThrow({ where: { tenant_id: org, key: "operator" } });
      await admin.userRoleAssignment.create({ data: { tenant_id: org, user_id: somado.userId, role_id: operador.id } });
      const antigo = await pessoa("admin-antigo", "tenant_admin", []);
      await admin.user.update({ where: { id: antigo.userId }, data: { created_at: new Date("2026-01-05T12:00:00.000Z") } });
      for (const [nome, quem] of [["somado", somado], ["antigo", antigo]] as const) {
        assert.equal(await linhas(quem.userId), 0, nome);
        for (const caminho of ["/users", "/financial-titles?direction=receivable"]) {
          const resposta = await chamar(quem, "GET", caminho);
          assert.equal(resposta.status, 200, `${nome} · ${caminho}: ${resposta.texto}`);
        }
      }
      // Somado e com pátio gravado: o alcance gravado é que vale.
      await admin.userAccessScope.create({ data: { tenant_id: org, user_id: somado.userId, scope_type: "YARD", yard_id: a.patio, created_by: somado.userId, updated_by: somado.userId } });
      assert.deepEqual((await chamar(somado, "GET", "/financial-summary")).corpo, RECUSA);

      // Filial antiga só no cadastro, sem alcance gravado: não restringe o administrador, e segue restringindo os outros.
      await admin.user.update({ where: { id: segundo.userId }, data: { branch_id: a.filial } });
      assert.equal((await chamar(segundo, "GET", "/sessions")).status, 200, "administrador com a filial antiga no cadastro");
      const comum = await cadastrar("auditor-filial-antiga", "auditor", []);
      await admin.user.update({ where: { id: comum.userId }, data: { branch_id: a.filial } });
      assert.equal(await inteira(comum.userId), false, "quem não é administrador segue na filial");
      // A mesma filial, agora gravada no alcance: restringe.
      assert.deepEqual((await chamar(restritos["só da filial A"]!, "GET", "/financial-summary")).corpo, RECUSA, "filial gravada");
      await admin.user.update({ where: { id: segundo.userId }, data: { branch_id: null } });

      // O token ainda diz administrador; o banco, não.
      await admin.userRoleAssignment.deleteMany({ where: { tenant_id: org, user_id: segundo.userId } });
      assert.deepEqual((await chamar(segundo, "GET", "/financial-summary")).corpo, RECUSA);
    });

    await t.test("administrador de OUTRA organização, com a mesma identidade nas duas, não conta como administrador nesta", async () => {
      const { normalizePairIdentity } = await import("../src/modules/auth/services/identity-resolver.js");
      const outraOrg = (await novaOrganizacao(h!, "trava-area-outra")).tenantId;
      const aqui = await cadastrar("comum-aqui", "operator", ROLE_PERMISSIONS.operator);
      const la = await novoUsuario(h!, outraOrg, "admin-la", "tenant_admin");
      for (const [tenantId, userId] of [[org, aqui.userId], [outraOrg, la.userId]] as const) {
        await admin.$transaction((tx: any) => normalizePairIdentity(tx, tenantId, userId));
      }
      const ligadas = await admin.$executeRawUnsafe(
        "UPDATE auth_identity_links SET identity_id = (SELECT identity_id FROM auth_identity_links WHERE tenant_id = $1::uuid AND user_id = $2::uuid) WHERE tenant_id = $3::uuid AND user_id = $4::uuid",
        org, aqui.userId, outraOrg, la.userId,
      );
      assert.equal(ligadas, 1, "as duas contas são da mesma pessoa");
      assert.equal(await inteira(la.userId, outraOrg), true, "controle: lá ela é administradora");
      assert.equal(await inteira(aqui.userId, org), false, "aqui, não");
      assert.equal(await inteira(la.userId, org), false, "a conta de lá não vale aqui");
    });

    await t.test("o segundo administrador, sem alcance gravado, lê e troca o alcance de um operador do pátio B e o convida", async () => {
      const segundo = await pessoa("segundo-admin-gere", "tenant_admin", []);
      const operador = await cadastrar("operador-b-gerido", "operator", ROLE_PERMISSIONS.operator, { tipo: "YARD", id: b.patio });
      assert.equal((await chamar(segundo, "GET", `/users/${operador.userId}/access-scope`)).status, 200);
      const troca = await chamar(segundo, "PUT", `/users/${operador.userId}/access-scope`, { expected_scopes: [{ scope_type: "YARD", resource_id: b.patio }], scopes: [{ scope_type: "YARD", resource_id: a.patio }] });
      assert.equal(troca.status, 200, troca.texto);
      assert.ok(![403, 404].includes((await chamar(segundo, "POST", `/auth/users/${operador.userId}/invite`, {})).status));
    });

    await t.test("o que já separa segue: convidar e ler o alcance de quem é do pátio dela; o de B é 404", async () => {
      const quem = restritos["só do pátio A"]!;
      const convite = await chamar(quem, "POST", `/auth/users/${deA.userId}/invite`, {});
      assert.notEqual(motivo(convite), MOTIVO, convite.texto);
      assert.ok(![403, 404].includes(convite.status), `o convite chegou ao serviço: ${convite.status} ${convite.texto}`);
      assert.equal((await chamar(quem, "POST", `/auth/users/${deB.userId}/invite`, {})).status, 404);
      assert.equal((await chamar(quem, "GET", `/users/${deB.userId}/access-scope`)).status, 404);
      assert.equal((await chamar(quem, "GET", `/users/${deA.userId}/access-scope`)).status, 200);
      // Sem alcance gravado, só o administrador vale empresa inteira: quem tem a permissão de gerir pessoas e não é
      // administrador não vê ninguém além de si.
      const naoAdministrador = restritos["sem pátio"]!;
      for (const alvo of [deA, deB]) {
        const leitura = await chamar(naoAdministrador, "GET", `/users/${alvo.userId}/access-scope`);
        assert.equal(leitura.status, 404, `não administrador, sem alcance: ${leitura.texto}`);
      }
      assert.equal((await chamar(naoAdministrador, "GET", `/users/${naoAdministrador.userId}/access-scope`)).status, 200, "a permissão ela tem");
    });

    await t.test("o administrador da empresa inteira chega ao serviço nas seis", async () => {
      for (const [acao, metodo, caminho, corpo] of acoes("amplo")) {
        const resposta = await chamar(amplo, metodo, caminho, corpo);
        if (acao === "dar acesso") {
          // Chegou ao serviço: dar acesso exige login já existente no grupo econômico. O 201 está em bapporg2s_concessao-db.
          assert.deepEqual([resposta.status, motivo(resposta)], [404, "login_not_found_in_group"], resposta.texto);
          continue;
        }
        assert.ok(resposta.status >= 200 && resposta.status < 300, `${acao}: ${resposta.status} ${resposta.texto}`);
      }
      assert.equal((await chamar(deB, "GET", "/me")).status, 401, "a senha redefinida derruba a sessão");
    });
  });

  test("T-25b ninguém deixa outra pessoa alcançar mais do que ele mesmo alcança, por porta nenhuma", async (t) => {
    const [{ ROLE_PERMISSIONS }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { PrismaUserAccessScopeStore }] = await Promise.all([
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/services/user-access-scope.service.js"),
    ]);
    // Criar, editar e reativar pessoa são rotas trancadas a quem é restrito. A regra tem de valer também quando elas
    // abrirem, por isso aqui se chama o serviço de produção, no papel sem bypass, com o autor restrito.
    const servico = new PrismaCoreSaasService(new PrismaCoreSaasStore(h!.client), h!.client);
    const comoAtor = (quem: Pessoa) => ({ tenantId: org, userId: quem.userId, authenticatedActor: jwtFixtureActor(org, quem.userId), email: quem.email, roles: ["tenant_admin"], permissions: ["users.manage"], authType: "jwt" }) as never;
    const doPatioA = { tipo: "YARD", id: a.patio } as const;
    const autorA = restritos["só do pátio A"]!;
    const linhas = (userId: string) => admin.userAccessScope.findMany({ where: { tenant_id: org, user_id: userId }, select: { scope_type: true, yard_id: true, branch_id: true } });
    const perfis = async (userId: string) => ((await admin.userRoleAssignment.findMany({ where: { tenant_id: org, user_id: userId }, include: { role: true } })) as Json[]).map((item) => item.role.key as string).sort();
    const recusado = (promessa: Promise<unknown>, rotulo: string, razao = "scope_not_grantable") =>
      assert.rejects(promessa, (erro: Json) => erro.statusCode === 403 && erro.reason === razao, rotulo);
    /** Espera até `quantos` pedidos estarem parados na linha da pessoa. */
    const esperandoALinha = async (quantos: number): Promise<void> => {
      const prazo = Date.now() + 30_000;
      for (let esperando = 0; esperando < quantos; ) {
        assert.ok(Date.now() < prazo, "os pedidos têm de esperar a linha da pessoa");
        [{ esperando }] = (await admin.$queryRawUnsafe(
          "SELECT count(*)::int AS esperando FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FROM users%'",
        )) as [{ esperando: number }];
      }
    };
    const recusadoPelaRota = (resposta: Resposta, rotulo: string, razao = "scope_not_grantable") => assert.deepEqual([resposta.status, motivo(resposta)], [403, razao], `${rotulo}: ${resposta.texto}`);

    await t.test("esvaziar o alcance de administrador ativo é recusado e preserva o pátio gravado", async () => {
      const gerente = await pessoa("gerente-unidade-a", "legacy_unit_manager", (ROLE_PERMISSIONS as Record<string, readonly string[]>).legacy_unit_manager!, doPatioA);
      const alvo = await cadastrar("admin-alvo-a", "tenant_admin", [], doPatioA);
      const antes = await linhas(alvo.userId);
      assert.deepEqual(antes, [{ scope_type: "YARD", yard_id: a.patio, branch_id: null }]);
      for (const [nome, quem, status, razao] of [
        ["administrador do pátio A", autorA, 422, "access_scope_required"],
        ["gestor de unidade do pátio A", gerente, 403, "target_not_manageable"],
      ] as const) {
        const resposta = await chamar(quem, "PUT", `/users/${alvo.userId}/access-scope`, { expected_scopes: [{ scope_type: "YARD", resource_id: a.patio }], scopes: [] });
        assert.deepEqual([resposta.status, motivo(resposta)], [status, razao], `${nome}: ${resposta.texto}`);
        assert.deepEqual(await linhas(alvo.userId), antes, nome);
        assert.equal(await inteira(alvo.userId), false, nome);
      }
      // A filial antiga no cadastro não substitui o alcance gravado.
      await admin.user.update({ where: { id: alvo.userId }, data: { branch_id: a.filial } });
      const comFilial = await chamar(autorA, "PUT", `/users/${alvo.userId}/access-scope`, { expected_scopes: [{ scope_type: "YARD", resource_id: a.patio }], scopes: [] });
      assert.deepEqual([comFilial.status, motivo(comFilial)], [422, "access_scope_required"], comFilial.texto);
      assert.deepEqual(await linhas(alvo.userId), antes);
      // O reenvio do pátio explícito continua aceito.
      assert.equal((await chamar(autorA, "PUT", `/users/${alvo.userId}/access-scope`, { expected_scopes: [{ scope_type: "YARD", resource_id: a.patio }], scopes: [{ scope_type: "YARD", resource_id: a.patio }] })).status, 200);
      assert.deepEqual(await linhas(alvo.userId), antes);
      const esvaziar = await chamar(amplo, "PUT", `/users/${alvo.userId}/access-scope`, { expected_scopes: [{ scope_type: "YARD", resource_id: a.patio }], scopes: [] });
      assert.deepEqual([esvaziar.status, motivo(esvaziar)], [422, "access_scope_required"], esvaziar.texto);
      assert.deepEqual(await linhas(alvo.userId), antes, "o alcance gravado permanece após a recusa ao administrador da empresa inteira");
      assert.equal(await inteira(alvo.userId), false);
    });

    await t.test("esvaziar o alcance de quem não é administrador passa, a não ser que a filial do cadastro dê mais pátios", async () => {
      const comum = await cadastrar("comum-a", "operator", ROLE_PERMISSIONS.operator, doPatioA);
      assert.equal((await chamar(autorA, "PUT", `/users/${comum.userId}/access-scope`, { expected_scopes: [{ scope_type: "YARD", resource_id: a.patio }], scopes: [] })).status, 200);
      assert.deepEqual(await linhas(comum.userId), []);

      await admin.yard.create({ data: { tenant_id: org, branch_id: a.filial, name: `Segundo pátio ${tag}`, address: "Rua Dois" } });
      const comFilial = await cadastrar("comum-filial-a", "operator", ROLE_PERMISSIONS.operator, doPatioA);
      await admin.user.update({ where: { id: comFilial.userId }, data: { branch_id: a.filial } });
      const antes = await linhas(comFilial.userId);
      recusadoPelaRota(await chamar(autorA, "PUT", `/users/${comFilial.userId}/access-scope`, { expected_scopes: [{ scope_type: "YARD", resource_id: a.patio }], scopes: [] }), "a filial do cadastro tem dois pátios");
      assert.deepEqual(await linhas(comFilial.userId), antes);
    });

    // Junção do trem: a trava por área × a escrita da filial (B-SEG-FILIAL-ESCRITA). Sem alcance gravado, só o administrador da
    // organização vale como empresa inteira; o perfil de plataforma esvaziado tem de perder a filial, nunca ganhar as outras.
    await t.test("esvaziar o alcance de quem tem perfil de plataforma não amplia nada: a pessoa perde a própria filial", async () => {
      const daFilialA = restritos["só da filial A"]!;
      const FILIAIS = ["branches:create", "branches:read", "branches:update"];
      // Os locais nascem como setor sem filial acima; aqui cada um é a própria filial.
      await admin.branch.updateMany({ where: { id: { in: [a.filial, b.filial] } }, data: { kind: "FILIAL" } });
      const editar = (quem: Pessoa, filial: string) => chamar(quem, "PATCH", `/branches/${filial}`, { status: "active" });
      assert.equal((await editar(daFilialA, a.filial)).status, 200, "o administrador da filial A edita a dele");
      const naOutra = await editar(daFilialA, b.filial);
      assert.deepEqual([naOutra.status, naOutra.corpo], [404, (await editar(daFilialA, randomUUID())).corpo], "a outra responde como a inexistente");
      for (const papel of ["platform_admin", "super_admin"]) {
        const alvo = await pessoa(`filial-${papel.replace("_", "-")}`, papel, FILIAIS, { tipo: "BRANCH", id: a.filial });
        assert.deepEqual([(await editar(alvo, a.filial)).status, (await editar(alvo, b.filial)).status], [200, 404], `${papel} com a filial A`);
        const esvaziou = await chamar(daFilialA, "PUT", `/users/${alvo.userId}/access-scope`, { expected_scopes: [{ scope_type: "BRANCH", resource_id: a.filial }], scopes: [] });
        assert.equal(esvaziou.status, 200, esvaziou.texto);
        assert.deepEqual([await linhas(alvo.userId), await inteira(alvo.userId)], [[], false], papel);
        assert.deepEqual([(await editar(alvo, a.filial)).status, (await editar(alvo, b.filial)).status], [404, 404], `${papel} sem alcance`);
        const criou = await chamar(alvo, "POST", "/branches", { name: "Filial nova", code: `N${papel}${tag}` });
        assert.equal(criou.status, 403, criou.texto);
      }
    });

    await t.test("dar o perfil de administrador a quem não tem alcance gravado: recusado, e o perfil não muda", async () => {
      const alvo = await cadastrar("sem-alcance-perfil", "operator", ROLE_PERMISSIONS.operator);
      await assert.rejects(servico.updateUser({ userId: alvo.userId, tenantId: org, roles: ["operator", "tenant_admin"] }, comoAtor(autorA)), (erro: Json) => erro.statusCode === 404 && erro.reason === "user_not_found", "promover sem alcance");
      assert.deepEqual(await perfis(alvo.userId), ["operator"]);
      await admin.userAccessScope.create({
        data: { tenant_id: org, user_id: alvo.userId, scope_type: "YARD", yard_id: a.patio, created_by: alvo.userId, updated_by: alvo.userId },
      });
      await servico.updateUser({ userId: alvo.userId, tenantId: org, roles: ["operator", "tenant_admin"] }, comoAtor(amplo));
      assert.deepEqual(await perfis(alvo.userId), ["operator", "tenant_admin"]);
    });

    await t.test("criar ou convidar administrador sem alcance, ou pessoa de outra filial: recusado, e ninguém nasce", async () => {
      const pessoas = () => admin.user.count({ where: { tenant_id: org } });
      const antes = await pessoas();
      const nova = (rotulo: string, roles: string[], branchIds: string[] = []) => ({ tenantId: org, name: "Pessoa nova", email: `t25b-${rotulo}-${tag}@example.com`, roles, branchIds }) as never;
      await recusado(servico.createUser(nova("admin", ["tenant_admin"]), comoAtor(autorA)), "criar administrador sem alcance");
      await recusado(servico.createUser(nova("admin-filial-a", ["tenant_admin"], [a.filial]), comoAtor(autorA)), "criar administrador com filial só no cadastro");
      await recusado(servico.createUser(nova("filial-b", ["operator"], [b.filial]), comoAtor(autorA)), "criar na filial B");
      assert.equal(await pessoas(), antes);
      // Plano B-USUARIOS-POR-PATIO §4: sem onde trabalhar, ninguém nasce (D-DONO-2312-ADMINISTRADOR-SO-NASCE-COM-CRITERIO).
      await assert.rejects(
        servico.createUser(nova("comum", ["operator"]), comoAtor(autorA)),
        (erro: Json) => erro.statusCode === 422 && erro.reason === "access_scope_required",
      );
      assert.equal(await pessoas(), antes, "criar quem não alcança nada não passa");
      const semAlcance = await cadastrar("admin-sem-alcance", "tenant_admin", []);
      assert.equal((await chamar(autorA, "POST", `/auth/users/${semAlcance.userId}/invite`, {})).status, 403, "e não o convida");
    });

    await t.test("reativar administrador sem alcance gravado: recusado, e ele segue inativo", async () => {
      const alvo = await cadastrar("admin-inativo", "tenant_admin", []);
      await admin.user.update({ where: { id: alvo.userId }, data: { status: "inactive" } });
      const situacao = async () => (await admin.user.findUniqueOrThrow({ where: { id: alvo.userId } })).status as string;
      await recusado(servico.updateUser({ userId: alvo.userId, tenantId: org, status: "active" }, comoAtor(autorA)), "reativar", "target_not_manageable");
      assert.equal(await situacao(), "inactive");
      await servico.updateUser({ userId: alvo.userId, tenantId: org, status: "active" }, comoAtor(amplo));
      assert.equal(await situacao(), "active");
    });

    await t.test("quem alcança menos não rebaixa, renomeia, desativa nem convida quem alcança mais", async () => {
      // O alvo vale empresa inteira: administrador sem alcance gravado, com a filial A só no cadastro antigo.
      const alvo = await cadastrar("admin-filial-antiga", "tenant_admin", []);
      await admin.user.update({ where: { id: alvo.userId }, data: { branch_id: a.filial } });
      const daFilial = restritos["só da filial A"]!;
      const gerenteDaFilial = await pessoa("gerente-filial-a", "legacy_unit_manager", [], { tipo: "BRANCH", id: a.filial });
      const retratoDoAlvo = async () => {
        const { name, status } = await admin.user.findUniqueOrThrow({ where: { id: alvo.userId } });
        return { name, status, perfis: await perfis(alvo.userId), linhas: await linhas(alvo.userId), inteira: await inteira(alvo.userId) };
      };
      const antes = await retratoDoAlvo();
      assert.equal(antes.inteira, true);
      for (const [nome, quem] of [["administrador da filial A", daFilial], ["gestor de unidade da filial A", gerenteDaFilial], ["administrador do pátio A", autorA]] as const) {
        for (const escopos of [[{ scope_type: "YARD", resource_id: a.patio }], []]) {
          const resposta = await chamar(quem, "PUT", `/users/${alvo.userId}/access-scope`, { scopes: escopos });
          assert.deepEqual([resposta.status, motivo(resposta)], [403, "target_not_manageable"], `${nome}: ${resposta.texto}`);
        }
        const convite = await chamar(quem, "POST", `/auth/users/${alvo.userId}/invite`, {});
        assert.deepEqual([convite.status, motivo(convite)], [403, "target_not_manageable"], `${nome} convida: ${convite.texto}`);
      }
      for (const [rotulo, mudanca] of [["renomear", { name: "Outro nome" }], ["desativar", { status: "inactive" }], ["trocar o perfil", { roles: ["operator"] }]] as const) {
        await recusado(servico.updateUser({ userId: alvo.userId, tenantId: org, ...mudanca } as never, comoAtor(daFilial)), rotulo, "target_not_manageable");
      }
      assert.deepEqual(await retratoDoAlvo(), antes);
      // Controle: quem vê a empresa inteira rebaixa.
      assert.equal((await chamar(amplo, "PUT", `/users/${alvo.userId}/access-scope`, { expected_scopes: [], scopes: [{ scope_type: "YARD", resource_id: a.patio }] })).status, 200);
      assert.equal(await inteira(alvo.userId), false);
    });

    await t.test("o alvo passa a alcançar mais enquanto a troca espera a linha dele: recusada, e o alcance novo fica", async () => {
      const alvo = await cadastrar("admin-que-cresce", "tenant_admin", [], doPatioA);
      const alcances = new PrismaUserAccessScopeStore(h!.client);
      let troca: Promise<string> = Promise.resolve("");
      await admin.$transaction(async (tx: any) => {
        await tx.$queryRawUnsafe("SELECT id FROM users WHERE id = $1::uuid FOR UPDATE", alvo.userId);
        await tx.userAccessScope.deleteMany({ where: { tenant_id: org, user_id: alvo.userId } });
        troca = alcances.replace({ tenantId: org, userId: alvo.userId, actorUserId: autorA.userId, actor: jwtFixtureActor(org, autorA.userId), scopes: [{ scopeType: "YARD", resourceId: a.patio }] })
          .then(() => "passou", (erro: Json) => String(erro.reason ?? erro.message));
        await esperandoALinha(1);
      }, { timeout: 60_000 });
      assert.equal(await troca, "target_not_manageable");
      assert.deepEqual(await linhas(alvo.userId), []);
    });

    await t.test("dar o perfil e esvaziar o alcance ao mesmo tempo: um só passa, nas duas ordens possíveis", async () => {
      // Os dois pelo serviço que a rota usa: pelo app inteiro um pedido gasta segundos antes de chegar à linha, e o outro
      // estouraria o prazo da transação esperando.
      const alcances = new PrismaUserAccessScopeStore(h!.client);
      const desfecho = (erro: Json) => String(erro.reason ?? erro.message);
      for (let rodada = 0; rodada < 4; rodada += 1) {
        const alvo = await cadastrar(`corrida-${rodada}`, "operator", ROLE_PERMISSIONS.operator, doPatioA);
        const promover = () => servico.updateUser({ userId: alvo.userId, tenantId: org, roles: ["tenant_admin"] }, comoAtor(autorA)).then(() => "passou", desfecho);
        const esvaziar = () => alcances.replace({ tenantId: org, userId: alvo.userId, actorUserId: autorA.userId, actor: jwtFixtureActor(org, autorA.userId), scopes: [] }).then(() => "passou", desfecho);
        // A organização é o primeiro mutex de ambos. Enfileira o primeiro antes de iniciar o segundo e mede a
        // cadeia real de bloqueadores; nenhuma espera depende de relógio ou de outros testes no mesmo banco.
        let pedidos: Promise<string[]> = Promise.resolve([]);
        await admin.$transaction(async (tx: any) => {
          const [{ pid }] = await tx.$queryRawUnsafe("SELECT pg_backend_pid()::int AS pid");
          await tx.$queryRawUnsafe("SELECT id FROM tenants WHERE id = $1::uuid FOR NO KEY UPDATE", org);
          const espera = async (bloqueador: number): Promise<number> => {
            for (let i = 0; i < 10000; i += 1) {
              const rows = await admin.$queryRawUnsafe(
                `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
                   AND query ILIKE '%FROM%tenants%FOR NO KEY UPDATE%' AND $1::int = ANY(pg_blocking_pids(pid))`, bloqueador,
              ) as Array<{ pid: number }>;
              if (rows.length === 1) return rows[0]!.pid;
              await new Promise<void>((resolve) => setImmediate(resolve));
            }
            throw new Error("pedido não aguardou a trava da organização");
          };
          const primeiro = rodada % 2 === 0 ? promover() : esvaziar();
          const primeiroPid = await espera(pid);
          const segundo = rodada % 2 === 0 ? esvaziar() : promover();
          await espera(primeiroPid);
          pedidos = Promise.all([primeiro, segundo]);
        }, { timeout: 60_000 });
        const resultados = await pedidos;
        assert.deepEqual(resultados, rodada % 2 === 0 ? ["passou", "access_scope_required"] : ["passou", "user_not_found"], `rodada ${rodada}`);
        const virouAdministrador = (await perfis(alvo.userId)).includes("tenant_admin");
        assert.equal((await linhas(alvo.userId)).length, virouAdministrador ? 1 : 0, "nunca administrador sem alcance");
      }
    });
  });
}
