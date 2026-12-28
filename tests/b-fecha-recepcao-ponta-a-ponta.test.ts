import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { recipientForStart } from "./helpers/release-recipient-start.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { JPEG_BYTES } from "./helpers/upload-fixtures.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

// B-FECHA-RECEPCAO-TELA (F1b) — T-REC-05: o caminho INTEIRO de um veículo novo pela web, para cada perfil de pátio, no app
// real sobre PostgreSQL com papel sem bypass de RLS. Cada chamada sai de uma linha de `ROTAS`: antes de usá-la, o teste lê
// o arquivo da tela e exige o trecho que faz aquela chamada, e manda o cabeçalho com a página de onde ela parte (o servidor
// confere a tela dos papéis do legado). Pátio, perfil, tipo e item vêm do que as LEITURAS da tela devolveram, nunca dos ids
// do preparo; leitura recusada derruba o caso. Do processo em diante, nenhuma gravação direta no banco.
//
// Cada pessoa ENTRA pelo login do app e manda o token da sessão: perfil, permissões e negações são os GRAVADOS no Postgres.
// Cabeçalho de desenvolvimento (`x-role`) leria o catálogo do código e não provaria nada sobre o banco.

const connectionString = process.env.DATABASE_URL;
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
  anexo: { metodo: "POST", caminho: "/attachments", pagina: DOSSIE, arquivo: "frontend/src/modules/attachments/attachments.service.ts", trechos: ['apiFormDataRequest<unknown>("/attachments"'] },
  lerLiberacao: { metodo: "GET", caminho: "/impound-processes/:id/release", pagina: DOSSIE, arquivo: `${TELAS}/release/release.service.ts`, trechos: ['releasePath(processId), context'] },
  transporte: { metodo: "POST", caminho: "/impound-processes/:id/release/transport", pagina: DOSSIE, arquivo: `${TELAS}/release/release.service.ts`, trechos: ['releasePath(processId, "/transport")'] },
  aprovar: { metodo: "POST", caminho: "/impound-processes/:id/release/approve", pagina: DOSSIE, arquivo: `${TELAS}/release/release.service.ts`, trechos: ['releasePath(processId, "/approve")'] },
  previa: { metodo: "GET", caminho: "/impound-processes/:id/charges/settlement-preview", pagina: DOSSIE, arquivo: `${TELAS}/release/release.service.ts`, trechos: ['/charges/settlement-preview'] },
  quitar: { metodo: "POST", caminho: "/impound-processes/:id/charges/settle", pagina: DOSSIE, arquivo: `${TELAS}/release/release.service.ts`, trechos: ['/charges/settle'] },
  consumir: { metodo: "POST", caminho: "/impound-processes/:id/release/consume", pagina: DOSSIE, arquivo: `${TELAS}/release/release.service.ts`, trechos: ['releasePath(processId, "/consume")'] },
  liberacao: { metodo: "POST", caminho: "/impound-processes/:id/release/start", pagina: DOSSIE, arquivo: `${TELAS}/release/release.service.ts`, trechos: ['releasePath(processId, "/start")'] },
} as const satisfies Record<string, Rota>;

type Json = Record<string, any>;
type Pessoa = { readonly userId: string; readonly headers: Record<string, string> };

if (!connectionString) {
  test("T-REC-05 requer DATABASE_URL", { skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte." });
} else {
  // Antes de carregar qualquer módulo que leia a configuração: o job `backend` do CI exporta `memory`.
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  const pastaDeFotos = mkdtempSync(path.join(tmpdir(), "recepcao-e2e-"));
  process.env.CHECKLIST_STORAGE_LOCAL_DIR = pastaDeFotos;
  let h: SessaoRealHarness | undefined;
  let admin: any;
  const seed = {} as { orgA: string; orgB: string; patio: string; outroPatio: string; tag: string };

  after(async () => {
    if (h) await desmontarSessaoReal(h);
    rmSync(pastaDeFotos, { recursive: true, force: true });
  });

  async function chamar(nome: keyof typeof ROTAS, quem: Pessoa, id?: string, corpo?: Json | FormData, consulta = "") {
    const rota: Rota = ROTAS[nome];
    assert.ok(existsSync(rota.arquivo), `a tela que chama ${rota.metodo} ${rota.caminho} existe (${rota.arquivo})`);
    const fonte = readFileSync(rota.arquivo, "utf8");
    for (const trecho of rota.trechos) assert.ok(fonte.includes(trecho), `${rota.arquivo} faz ${rota.metodo} ${rota.caminho} (trecho: ${trecho})`);
    const multipart = corpo instanceof FormData;
    const resposta = await fetch(`${h!.baseUrl}/api/v1${rota.caminho.replace(":id", id ?? "")}${consulta}`, {
      method: rota.metodo,
      headers: {
        ...quem.headers,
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

  /** O perfil com as permissões do catálogo GRAVADAS no banco da organização (é delas que a sessão vive). */
  async function gravarPerfil(tenantId: string, papel: string): Promise<void> {
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const role = (await admin.role.findFirst({ where: { tenant_id: tenantId, key: papel } })) ?? (await admin.role.create({ data: { tenant_id: tenantId, key: papel, name: `Papel ${papel}`, scope: "tenant" } }));
    for (const key of (ROLE_PERMISSIONS as Record<string, readonly string[]>)[papel]!) {
      const permission = await ensurePermission(admin, key);
      await admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      });
    }
  }

  /** Pessoa com perfil, alcance e (se houver) negação individual gravados no banco, que entrou pelo login de verdade. */
  async function pessoa(tenantId: string, papel: string, yardId?: string, negada?: string): Promise<Pessoa> {
    await gravarPerfil(tenantId, papel);
    const novo = await novoUsuario(h!, tenantId, papel.replace("legacy_", "").replaceAll("_", "-"), papel);
    const autoria = { created_by: novo.userId, updated_by: novo.userId };
    await admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: novo.userId, scope_type: yardId ? "YARD" : "ORGANIZATION", ...(yardId ? { yard_id: yardId } : {}), ...autoria },
    });
    if (negada) {
      const permission = await ensurePermission(admin, negada);
      await admin.userPermissionGrant.create({
        data: { tenant_id: tenantId, user_id: novo.userId, permission_id: permission.id, effect: "deny", starts_at: new Date(Date.now() - 3_600_000), reason: "negação individual do teste", ...autoria },
      });
    }
    const sessao = await entrar(h!, { tenantId, email: novo.email, password: novo.password });
    return { userId: novo.userId, headers: portador(sessao.accessToken) };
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
        owner_name: "Proprietario de teste",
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
    h = await montarSessaoReal(connectionString!);
    admin = h.admin;
    const { env } = await import("../src/config/env.js");
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "as permissões vêm do banco");
    const [postura] = (await h.client.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Json[];
    assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false });
    const [impound, attachments, { FakeEvidenceScanner }] = await Promise.all([
      import("../src/modules/impound/impound.service.js"),
      import("../src/modules/attachments/attachment.storage.js"),
      import("../src/modules/evidence/evidence-storage.js"),
    ]);
    impound.resetImpoundRuntimeForTests();
    attachments.configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));

    seed.tag = randomUUID().slice(0, 8);
    const orgA = { id: (await novaOrganizacao(h, "recepcao-web-a")).tenantId };
    const orgB = { id: (await novaOrganizacao(h, "recepcao-web-b")).tenantId };
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, MODULOS, [orgA.id, orgB.id]);
    seed.orgA = orgA.id;
    seed.orgB = orgB.id;
    const branch = await admin.branch.create({ data: { tenant_id: orgA.id, name: "Setor Um", code: `SET-${seed.tag}`, kind: "SETOR" } });
    const conta = await admin.financialAccount.create({ data: { tenant_id: orgA.id, name: "Conta do patio", kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true } });
    const patio = await admin.yard.create({ data: { tenant_id: orgA.id, name: "Patio Um", address: "Rua Sintetica, 1", branch_id: branch.id, financial_account_id: conta.id } });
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
      await t.test(papel, async (perfilTest) => {
        // Várias pessoas entram do mesmo endereço; o servidor novo zera a contagem, e o limite do login tem teste próprio.
        await h!.religarServidor();
        const quem = await pessoa(seed.orgA, papel, seed.patio);
        const operador = await pessoa(seed.orgA, "legacy_release_operator", seed.patio);
        const supervisor = await pessoa(seed.orgA, "legacy_yard_supervisor", seed.patio);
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
        // Outro pátio e outra organização tentam a primeira e a última foto em todos os perfis, e todas as posições no
        // primeiro perfil: a rota é a mesma, e repetir as do meio nos cinco só alongava o teste.
        const posicoes = vista.requiredSets as string[];
        for (const [ordem, posicao] of posicoes.entries()) {
          const comAlheios = indice === 0 || ordem === 0 || ordem === posicoes.length - 1;
          exigir(comAlheios ? await passo("foto", () => foto(posicao)) : await chamar("foto", quem, id, foto(posicao)), 201);
        }

        exigir(await passo("concluir", () => ({})), 200);
        assert.equal(exigir(await passo("lerVistoria"), 200).complete, true);
        const confirmed = await fetch(`${h!.baseUrl}/api/v1/impound-processes/${id}/reception-documents/confirm`, {
          method: "POST",
          headers: { ...quem.headers, "x-screen-path": DOSSIE.replace(":id", id), "content-type": "application/json" },
          body: JSON.stringify({ paper: ["trv"], version: 0 }),
        });
        assert.equal(confirmed.status, 200, await confirmed.text());
        exigir(await passo("transicao", () => ({ to: "ACTIVE_CUSTODY" })), 200);
        assert.equal(await situacao(), "ACTIVE_CUSTODY");

        const iniciada = await passo("liberacao", () => ({ ...recipientForStart }));
        assert.ok(iniciada.status === 200 || iniciada.status === 201, JSON.stringify(iniciada.corpo));
        assert.equal(await situacao(), "RELEASE_IN_PROGRESS");

        await perfilTest.test("T-REC-10: quitação e saída do mesmo veículo", async () => {
          const ler = async () => exigir(await chamar("lerLiberacao", supervisor, id), 200);
          let liberacao = await ler();
          assert.ok(liberacao.data.version, "versão devolvida pela liberação");
          exigir(await chamar("transporte", supervisor, id, { transport_mode: "CONVENIADO", expected_version: liberacao.data.version }), 200);
          liberacao = await ler();
          const arquivo = new FormData();
          arquivo.set("file", new Blob([JPEG_BYTES], { type: "image/jpeg" }), "oficio.jpg");
          arquivo.set("entity_type", "custody_document");
          arquivo.set("entity_id", id);
          arquivo.set("document_type", liberacao.approval.documentType);
          const documento = exigir(await chamar("anexo", supervisor, id, arquivo), 201);
          exigir(await chamar("aprovar", supervisor, id, { document_id: documento.data.id, authority_reference: "OFICIO-TESTE" }), 200);
          liberacao = await ler();
          const previa = exigir(await chamar("previa", operador, id), 200).data;
          assert.equal(previa.kind, "payment");
          assert.ok(Number(previa.amount) > 0);
          assert.ok(previa.account?.id && previa.today);
          const recusada = await chamar("consumir", supervisor, id, { expected_version: liberacao.data.version });
          exigir(recusada, 409, "release_debts_unsettled");
          assert.equal(await situacao(), "RELEASE_IN_PROGRESS");
          const liberacaoAposRecusa = await ler();
          assert.equal(liberacaoAposRecusa.data.status, liberacao.data.status, "recusa preserva a autorização");
          assert.equal(liberacaoAposRecusa.data.authorityApprovedAt, liberacao.data.authorityApprovedAt);
          const aposRecusa = exigir(await chamar("previa", operador, id), 200).data;
          assert.equal(aposRecusa.amount, previa.amount, "recusa preserva o débito");
          const quitacao = exigir(await chamar("quitar", operador, id, {
            amount: aposRecusa.amount, account_id: aposRecusa.account.id, payment_method: "pix", occurred_at: aposRecusa.today, client_action_id: randomUUID(),
          }), 200).data;
          assert.equal(quitacao.settlement.amount, previa.amount);
          assert.equal(quitacao.settledTotal, previa.amount);
          const quitada = exigir(await chamar("previa", operador, id), 200).data;
          assert.deepEqual([quitada.kind, quitada.amount], ["nothing_due", "0.00"]);
          liberacao = await ler();
          exigir(await chamar("consumir", supervisor, id, { expected_version: liberacao.data.version }), 200);
          assert.equal(await situacao(), "RELEASED");
        });
      });
    }
  });

  test("T-REC-05b negação individual gravada no banco: o perfil tem a chave, a pessoa não abre o processo e nada é gravado", async () => {
    await h!.religarServidor();
    // O mesmo perfil, sem a negação, faz a mesma leitura: a diferença é só a linha gravada para a pessoa.
    exigir(await chamar("opcoes", await pessoa(seed.orgA, "legacy_yard_operator", seed.patio)), 200);
    const negada = await pessoa(seed.orgA, "legacy_yard_operator", seed.patio, "impound:create");
    const antes = await admin.impoundProcess.count({ where: { tenant_id: seed.orgA } });
    exigir(await chamar("opcoes", negada), 403, "permission_required");
    exigir(await chamar("abrir", negada, undefined, { yard_id: seed.patio, origin_authority: "Autoridade de teste", vehicle_plate: "NEG0A00" }), 403, "permission_required");
    assert.equal(await admin.impoundProcess.count({ where: { tenant_id: seed.orgA } }), antes, "nada foi gravado");
  });
}
