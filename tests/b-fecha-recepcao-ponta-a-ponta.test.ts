import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { JPEG_BYTES } from "./helpers/upload-fixtures.js";

// B-FECHA-RECEPCAO-TELA (F1b) — T-REC-05: o caminho INTEIRO de um veículo novo pela web, para cada perfil de pátio, no app
// real sobre PostgreSQL com papel sem bypass de RLS. Cada chamada sai de uma linha de `ROTAS`: antes de usá-la, o teste lê
// o arquivo da tela e exige o trecho que faz aquela chamada, e manda o cabeçalho com a página de onde ela parte (o servidor
// confere a tela dos papéis do legado). Pátio, perfil, tipo e item vêm do que as LEITURAS da tela devolveram, nunca dos ids
// do preparo; leitura recusada derruba o caso. Do processo em diante, nenhuma gravação direta no banco.

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;
const MODULOS = ["dashboard", "patios", "impound", "field_operations", "work_orders"];
const PERFIS_DE_PATIO = ["legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"] as const;

const TELAS = "frontend/src/modules/patios";
const SERVICO = `${TELAS}/processes/processes.service.ts`;
const OPCOES = `${TELAS}/processes/entry-options.service.ts`;
const PROCESSOS = "/patios/processos";
const DOSSIE = "/patios/processos/:id";

type Rota = { readonly metodo: string; readonly caminho: string; readonly pagina: string; readonly arquivo: string; readonly trechos: readonly string[] };
const ROTAS = {
  opcoes: { metodo: "GET", caminho: "/impound-processes/entry-options", pagina: PROCESSOS, arquivo: OPCOES, trechos: ["/impound-processes/entry-options"] },
  sugestao: { metodo: "GET", caminho: "/impound-processes/entry-charge-suggestion", pagina: PROCESSOS, arquivo: OPCOES, trechos: ["/impound-processes/entry-charge-suggestion"] },
  setores: { metodo: "GET", caminho: "/impound-processes/branch-options", pagina: PROCESSOS, arquivo: SERVICO, trechos: ["/impound-processes/branch-options"] },
  abrir: { metodo: "POST", caminho: "/impound-processes", pagina: PROCESSOS, arquivo: SERVICO, trechos: ['("/impound-processes", { ...context, method: "POST"'] },
  ficha: { metodo: "GET", caminho: "/impound-processes/:id", pagina: DOSSIE, arquivo: SERVICO, trechos: ["`/impound-processes/${processId}`, context"] },
  transicao: { metodo: "POST", caminho: "/impound-processes/:id/transitions", pagina: DOSSIE, arquivo: `${TELAS}/processes/fsm.ts`, trechos: ["/transitions`"] },
  lerVistoria: { metodo: "GET", caminho: "/impound-processes/:id/inspection", pagina: DOSSIE, arquivo: SERVICO, trechos: ["export async function getInspection(", "/inspection`, context"] },
  gravarVistoria: { metodo: "PUT", caminho: "/impound-processes/:id/inspection", pagina: DOSSIE, arquivo: SERVICO, trechos: ["export async function saveInspection(", 'method: "PUT",'] },
  foto: { metodo: "POST", caminho: "/impound-processes/:id/inspection/photos", pagina: DOSSIE, arquivo: SERVICO, trechos: ["export async function uploadInspectionPhoto(", "/inspection/photos`"] },
  concluir: { metodo: "POST", caminho: "/impound-processes/:id/inspection/complete", pagina: DOSSIE, arquivo: SERVICO, trechos: ["/inspection/complete"] },
  liberacao: { metodo: "POST", caminho: "/impound-processes/:id/release/start", pagina: DOSSIE, arquivo: `${TELAS}/release/release.service.ts`, trechos: ['releasePath(processId, "/start")'] },
} as const satisfies Record<string, Rota>;

type Json = Record<string, any>;
type Pessoa = { readonly tenantId: string; readonly userId: string; readonly papel: string };

if (!connectionString) {
  test("T-REC-05 requer DATABASE_URL", { skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte." });
} else {
  const pastaDeFotos = mkdtempSync(path.join(tmpdir(), "recepcao-e2e-"));
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let url = "";
  const seed = {} as { orgA: string; orgB: string; patio: string; outroPatio: string; tag: string };

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
    rmSync(pastaDeFotos, { recursive: true, force: true });
  });

  async function chamar(nome: keyof typeof ROTAS, quem: Pessoa, id?: string, corpo?: Json | FormData, consulta = "") {
    const rota: Rota = ROTAS[nome];
    assert.ok(existsSync(rota.arquivo), `a tela que chama ${rota.metodo} ${rota.caminho} existe (${rota.arquivo})`);
    const fonte = readFileSync(rota.arquivo, "utf8");
    for (const trecho of rota.trechos) assert.ok(fonte.includes(trecho), `${rota.arquivo} faz ${rota.metodo} ${rota.caminho} (trecho: ${trecho})`);
    const multipart = corpo instanceof FormData;
    const resposta = await fetch(`${url}/api/v1${rota.caminho.replace(":id", id ?? "")}${consulta}`, {
      method: rota.metodo,
      headers: {
        "x-tenant-id": quem.tenantId,
        "x-user-id": quem.userId,
        "x-role": quem.papel,
        "x-screen-path": rota.pagina.replace(":id", id ?? ""),
        ...(corpo && !multipart ? { "content-type": "application/json" } : {}),
      },
      body: multipart ? corpo : corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: (texto ? JSON.parse(texto) : {}) as Json, rota: `${rota.metodo} ${rota.caminho}` };
  }
  const exigir = (resposta: Awaited<ReturnType<typeof chamar>>, status: number, motivo?: string) => {
    assert.equal(resposta.status, status, `${resposta.rota}: ${JSON.stringify(resposta.corpo)}`);
    if (motivo) assert.equal(resposta.corpo.error?.reason, motivo, resposta.rota);
    return resposta.corpo;
  };
  const foto = (position: string): FormData => {
    const form = new FormData();
    form.set("stage", "ENTRY");
    form.set("position", position);
    form.set("client_action_id", randomUUID());
    form.set("file", new Blob([JPEG_BYTES], { type: "image/jpeg" }), "foto.jpg");
    return form;
  };

  async function pessoa(tenantId: string, papel: string, yardId?: string): Promise<Pessoa> {
    const user = await admin.user.create({ data: { tenant_id: tenantId, name: "Pessoa de teste", email: `${randomUUID()}@recepcao.test`, status: "active" } });
    await admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: user.id, scope_type: yardId ? "YARD" : "ORGANIZATION", ...(yardId ? { yard_id: yardId } : {}), created_by: user.id, updated_by: user.id },
    });
    return { tenantId, userId: user.id, papel };
  }

  /** Tela "Novo processo": lê as opções, pede o item sugerido e abre com o que as leituras devolveram. */
  async function abrirPelaTela(quem: Pessoa, placa: string): Promise<string> {
    const opcoes = exigir(await chamar("opcoes", quem), 200);
    const { yards, profiles, vehicleTypes } = (opcoes.data ?? opcoes) as Json;
    assert.equal(yards.length, 1, "só o pátio do próprio recorte");
    assert.ok(profiles.length >= 1 && vehicleTypes.length >= 1, "há perfil e tipo para escolher");
    exigir(await chamar("setores", quem, undefined, undefined, `?yard_id=${yards[0].id}`), 200);
    const consulta = `?${new URLSearchParams({ profile_id: profiles[0].id, yard_id: yards[0].id, vehicle_type_id: vehicleTypes[0].id })}`;
    const sugestao = exigir(await chamar("sugestao", quem, undefined, undefined, consulta), 200);
    const [item] = ((sugestao.data ?? sugestao) as Json).items as Json[];
    assert.ok(item, "com tarifa de remoção ligada, a tela recebe o item sugerido");
    const aberto = exigir(
      await chamar("abrir", quem, undefined, {
        profile_id: profiles[0].id,
        yard_id: yards[0].id,
        vehicle_type_id: vehicleTypes[0].id,
        origin_authority: "Autoridade de teste",
        vehicle_plate: placa,
        vehicle_brand: "Marca",
        vehicle_model: "Modelo",
        vehicle_color: "Prata",
        removal_document_number: `REM-${placa}`,
        charge_items: [{ tariff_id: item!.tariffId, service_catalog_id: item!.serviceCatalogId, kind: item!.kind, quantity: item!.quantity }],
      }),
      201,
    );
    return ((aberto.data?.process ?? aberto.data) as Json).id as string;
  }

  test("preparo: app real, papel sem bypass de RLS, organização com dois pátios, perfil e tarifa de remoção", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.CHECKLIST_STORAGE_LOCAL_DIR = pastaDeFotos;
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;
    const [postura] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Json[];
    assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = runtime;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, impound, attachments, { FakeEvidenceScanner }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/impound/impound.service.js"),
      import("../src/modules/attachments/attachment.storage.js"),
      import("../src/modules/evidence/evidence-storage.js"),
    ]);
    impound.resetImpoundRuntimeForTests();
    attachments.configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
    url = await getBaseUrl(server);

    seed.tag = randomUUID().slice(0, 8);
    const orgA = await admin.tenant.create({ data: { name: `Recepcao Web A ${seed.tag}`, slug: `recepcao-web-a-${seed.tag}`, modules: MODULOS } });
    const orgB = await admin.tenant.create({ data: { name: `Recepcao Web B ${seed.tag}`, slug: `recepcao-web-b-${seed.tag}`, modules: MODULOS } });
    seed.orgA = orgA.id;
    seed.orgB = orgB.id;
    const branch = await admin.branch.create({ data: { tenant_id: orgA.id, name: "Setor Um", code: `SET-${seed.tag}`, kind: "SETOR" } });
    const patio = await admin.yard.create({ data: { tenant_id: orgA.id, name: "Patio Um", address: "Rua Sintetica, 1", branch_id: branch.id } });
    const outro = await admin.yard.create({ data: { tenant_id: orgA.id, name: "Patio Dois", address: "Rua Sintetica, 2", branch_id: branch.id } });
    seed.patio = patio.id;
    seed.outroPatio = outro.id;
    const diaria = await admin.serviceCatalog.create({ data: { tenant_id: orgA.id, name: "Diaria" } });
    const perfil = await admin.jurisdictionProfile.create({
      data: { tenant_id: orgA.id, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: diaria.id },
    });
    const remocao = await admin.serviceCatalog.create({ data: { tenant_id: orgA.id, name: "Remocao", custody_profile_id: perfil.id } });
    const tabela = await admin.priceTable.create({ data: { tenant_id: orgA.id, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    for (const [servico, preco, cobranca] of [[remocao.id, "210.00", "AMOUNT"], [diaria.id, "40.00", "DAILY"]] as const) {
      await admin.tariff.create({
        data: { tenant_id: orgA.id, price_table_id: tabela.id, service_catalog_id: servico, name: null, unit_price: preco, currency: "BRL", origin: "test", status: "active", is_active: true, billing_mode: cobranca },
      });
    }
    await admin.vehicleType.create({ data: { tenant_id: orgA.id, name: "Automovel", category: "CAR" } });
  });

  test("T-REC-05 veículo novo, nos cinco perfis de pátio: da abertura à custódia ativa e à liberação iniciada, só por rotas e leituras que as telas fazem", async (t) => {
    const alheios = [await pessoa(seed.orgA, "legacy_yard_operator", seed.outroPatio), await pessoa(seed.orgB, "legacy_yard_operator")];
    for (const [indice, papel] of PERFIS_DE_PATIO.entries()) {
      await t.test(papel, async () => {
        const quem = await pessoa(seed.orgA, papel, seed.patio);
        const id = await abrirPelaTela(quem, `REC${indice}A0${indice}`);
        /** Antes de cada passo, outro pátio e outra organização tentam a MESMA chamada e recebem 404. */
        const passo = async (nome: keyof typeof ROTAS, corpo?: () => Json | FormData) => {
          for (const alheio of alheios) exigir(await chamar(nome, alheio, id, corpo?.()), 404);
          return chamar(nome, quem, id, corpo?.());
        };
        const situacao = async () => ((await (async () => { const r = exigir(await passo("ficha"), 200); return r.data ?? r; })()) as Json).status;

        exigir(await passo("transicao", () => ({ to: "RECEPTION" })), 200);
        assert.equal(await situacao(), "RECEPTION");

        // A janela abre: o servidor confirma que não há vistoria, e a foto ainda não entra.
        exigir(await passo("lerVistoria"), 404, "inspection_not_found");
        exigir(await chamar("foto", quem, id, foto("FRONT")), 409, "inspection_required");
        exigir(await passo("gravarVistoria", () => ({ inspected_at: new Date().toISOString(), expected_draft_revision: "vistoria-nova" })), 200);
        const vista = exigir(await passo("lerVistoria"), 200);
        assert.ok(vista.requiredSets.length > 0);
        exigir(await passo("transicao", () => ({ to: "ACTIVE_CUSTODY" })), 409, "reception_inspection_incomplete");
        exigir(await chamar("concluir", quem, id, {}), 409, "reception_inspection_incomplete");

        // Um campo por vez, cada um com a revisão que o anterior devolveu, como a tela faz.
        let revisao = vista.draftRevision as string;
        for (const campo of [{ bodywork_state: "Sem avarias aparentes" }, { paint_state: "Sem riscos aparentes" }, { tires_state: "Em bom estado" }, { internal_objects: "Nenhum" }, { missing_equipment: "Nenhum" }]) {
          const gravado = exigir(await passo("gravarVistoria", () => ({ ...campo, expected_draft_revision: revisao })), 200);
          revisao = gravado.data.draftRevision;
        }
        for (const posicao of vista.requiredSets as string[]) exigir(await passo("foto", () => foto(posicao)), 201);

        exigir(await passo("concluir", () => ({})), 200);
        assert.equal(exigir(await passo("lerVistoria"), 200).complete, true);
        exigir(await passo("transicao", () => ({ to: "ACTIVE_CUSTODY" })), 200);
        assert.equal(await situacao(), "ACTIVE_CUSTODY");

        const iniciada = await passo("liberacao", () => ({}));
        assert.ok(iniciada.status === 200 || iniciada.status === 201, JSON.stringify(iniciada.corpo));
        assert.equal(await situacao(), "RELEASE_IN_PROGRESS");
      });
    }
  });
}
