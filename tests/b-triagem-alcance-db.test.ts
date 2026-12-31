import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";
import {
  aceitarRevisado, juntarRevisados, COMPLETO, desmontarMundoTriagem, linha, linhasDa, montarMundoTriagem, noConsole, noPortal, novaCredencial, novaPlaca, novaUnidade, pedir, pessoa, type MundoTriagem,
} from "./helpers/triagem-mundo.js";
import { gravarAlcance, novaPessoa, type Pessoa } from "./helpers/work-order-yard.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";

// Cada pessoa só chega aos pedidos dos pátios dela, e cada órgão só ao próprio pedido, mesmo quando o veículo é o mesmo.

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  test("TRI alcance exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  const connectionString = withApplicationName(databaseUrl, buildApplicationName("triagem-alcance"));
  process.env.DATABASE_URL = connectionString;
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let promessa: Promise<MundoTriagem> | undefined;
  const mundo = () => (promessa ??= montarMundoTriagem(connectionString));
  after(async () => {
    const m = await promessa?.catch(() => undefined);
    if (m) await desmontarMundoTriagem(m);
  });

  const entrar = async (m: MundoTriagem, unidade: string, corpo: Record<string, unknown> = {}) => {
    const c = await novaCredencial(m, unidade);
    assert.equal((await pedir(m, c, { ...COMPLETO, plate: novaPlaca(), ...corpo })).status, 200);
    return (await linhasDa(m, c))[0]!;
  };
  const ids = async (m: MundoTriagem, quem: Pessoa) =>
    ((await noConsole(m, quem, "GET", "?limit=100")).body.data as Array<{ id: string }>).map((item) => item.id);

  test("TRI alcance: outro pátio, sem alcance e outra organização recebem 404 em toda rota, igual ao inexistente", async () => {
    const m = await mundo();
    const alvo = await entrar(m, m.unidade);
    const outro = await entrar(m, await novaUnidade(m.h.admin, m.org, m.p2));
    const doP2 = await pessoa(m, "operator", { patios: [m.p2] });
    const quemNaoAlcanca = [doP2, await pessoa(m, "operator", "nenhum"), await novaPessoa(m.h, m.outraOrg, "manager", "empresa")];
    const rotas = (id: string): Array<[string, string, unknown?]> => [
      ["GET", `/${id}`], ["GET", `/${id}/options`], ["PATCH", `/${id}/triage`, { expectedUpdatedAt: alvo.updated_at.toISOString(), city: "Outra" }],
      ["POST", `/${id}/receive`], ["POST", `/${id}/merge`, { targetCallId: outro.id }],
    ];
    for (const quem of quemNaoAlcanca) {
      assert.ok(!(await ids(m, quem)).includes(alvo.id));
      const inexistente = rotas(randomUUID());
      for (const [i, [metodo, caminho, corpo]] of rotas(alvo.id).entries()) {
        const r = await noConsole(m, quem, metodo, caminho, corpo);
        const falso = await noConsole(m, quem, inexistente[i]![0], inexistente[i]![1], inexistente[i]![2]);
        assert.deepEqual([caminho, r.status, r.body.error?.reason], [caminho, 404, "authority_removal_not_found"]);
        assert.deepEqual([r.status, r.body.error?.reason], [falso.status, falso.body.error?.reason]);
      }
    }
    // O destino da junção também é conferido, e o pátio novo da triagem.
    assert.equal((await noConsole(m, doP2, "POST", `/${outro.id}/merge`, { targetCallId: alvo.id })).status, 404);
    const mover = await noConsole(m, doP2, "PATCH", `/${outro.id}/triage`, { expectedUpdatedAt: outro.updated_at.toISOString(), yardId: m.p1 });
    assert.deepEqual([mover.status, mover.body.error.reason], [404, "yard_not_found"]);
    assert.deepEqual([(await linha(m, alvo.id)).status, (await linha(m, alvo.id)).city, (await linha(m, outro.id)).yard_id], ["OPEN", null, m.p2]);
  });

  test("TRI alcance: pedido juntado de outro pátio é contado, nunca mostrado, a quem não alcança aquele pátio", async () => {
    const m = await mundo();
    const plate = novaPlaca();
    const doP1 = await pessoa(m, "operator", { patios: [m.p1] });
    const dosDois = await pessoa(m, "operator", { patios: [m.p1, m.p2] });
    const primeiro = await novaCredencial(m, m.unidade);
    const segundo = await novaCredencial(m, await novaUnidade(m.h.admin, m.org, m.p2));
    assert.equal((await pedir(m, primeiro, { ...COMPLETO, plate })).status, 200);
    assert.equal((await pedir(m, primeiro, { ...COMPLETO, plate, freeText: "complemento do mesmo órgão" })).status, 200);
    assert.equal((await pedir(m, segundo, { ...COMPLETO, plate, freeText: "texto só do segundo pátio" })).status, 200);
    const principal = (await linhasDa(m, primeiro))[0]!;
    // O complemento da mesma credencial continua visível mesmo sem pátio próprio.
    await m.h.admin.$executeRaw`UPDATE authority_removal_requests
      SET joined_entries = jsonb_set(joined_entries, '{0,yardId}', 'null'::jsonb)
      WHERE tenant_id = ${m.org}::uuid AND id = ${principal.id}::uuid`;
    const abrir = async (quem: Pessoa) => (await noConsole(m, quem, "GET", `/${principal.id}`)).body.data;
    const visto = await abrir(doP1);
    assert.deepEqual([visto.joinedCount, visto.joined.length, visto.joinedHiddenCount], [2, 1, 1]);
    assert.ok(JSON.stringify(visto).includes("complemento do mesmo órgão"));
    assert.ok(!JSON.stringify(visto).includes("texto só do segundo pátio"));
    for (const quem of [dosDois, m.gestor]) {
      const tudo = await abrir(quem);
      assert.deepEqual([tudo.joined.length, tudo.joinedHiddenCount], [2, 0]);
      assert.ok(JSON.stringify(tudo).includes("texto só do segundo pátio"));
    }
  });

  test("TRI alcance: quem é do pátio vê, e só escolhe pátio que alcança; pedido sem pátio é só da empresa inteira", async () => {
    const m = await mundo();
    const alvo = await entrar(m, m.unidade);
    // Toda credencial tem unidade (F13); o pedido fica sem pátio porque a unidade não tem pátio padrão.
    const semPatio = await entrar(m, await novaUnidade(m.h.admin, m.org, null));
    const doP1 = await pessoa(m, "operator", { patios: [m.p1] });
    const lista = await ids(m, doP1);
    assert.ok(lista.includes(alvo.id) && !lista.includes(semPatio.id));
    assert.ok((await ids(m, m.gestor)).includes(semPatio.id));
    assert.equal((await noConsole(m, doP1, "GET", `/${semPatio.id}`)).status, 404);
    const opcoes = await noConsole(m, doP1, "GET", `/${alvo.id}/options`);
    assert.deepEqual(opcoes.body.data.yards.map((y: { id: string }) => y.id), [m.p1]);
    assert.deepEqual(opcoes.body.data.services.map((s: { id: string }) => s.id), [m.servico]);
  });

  test("TRI alcance: administrador da organização sem alcance gravado vê só o que o alcance efetivo dá", async () => {
    const m = await mundo();
    const alvo = await entrar(m, m.unidade);
    const admin = await pessoa(m, "tenant_admin", "nenhum");
    const { readEffectiveReachInTx } = await import("../src/modules/core-saas/access-scope/effective-reach.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const alcance = await withTenantRls(m.h.client, m.org, (tx) => readEffectiveReachInTx(tx, { tenantId: m.org, userId: admin.userId }));
    const alcanca = alcance.organizationWide || alcance.yardIds.has(m.p1);
    assert.equal((await noConsole(m, admin, "GET", `/${alvo.id}`)).status, alcanca ? 200 : 404);
    assert.equal((await ids(m, admin)).includes(alvo.id), alcanca);
  });

  test("TRI alcance: sem a chave, 403 em toda rota; com a de leitura, 403 só no que muda", async () => {
    const m = await mundo();
    const alvo = await entrar(m, m.unidade);
    const deLeitura: Array<[string, string]> = [["GET", ""], ["GET", `/${alvo.id}`], ["GET", "/preferences"]];
    const deAceite: Array<[string, string]> = [["GET", `/${alvo.id}/options`], ["PATCH", `/${alvo.id}/triage`], ["POST", `/${alvo.id}/receive`], ["POST", `/${alvo.id}/merge`]];
    for (const papel of ["finance", "field_technician"]) {
      const quem = await pessoa(m, papel, "empresa");
      for (const [metodo, caminho] of [...deLeitura, ...deAceite]) assert.equal((await noConsole(m, quem, metodo, caminho)).status, 403, `${papel} ${metodo} ${caminho}`);
    }
    const leitor = await pessoa(m, "viewer", "empresa");
    for (const [metodo, caminho] of deLeitura) assert.equal((await noConsole(m, leitor, metodo, caminho)).status, 200, caminho);
    for (const [metodo, caminho] of deAceite) assert.equal((await noConsole(m, leitor, metodo, caminho)).status, 403, caminho);
    const gestor = await noConsole(m, m.gestor, "GET", `/${alvo.id}`);
    const visto = await noConsole(m, leitor, "GET", `/${alvo.id}`);
    assert.equal(gestor.body.data.ownerName, COMPLETO.ownerName);
    assert.notEqual(visto.body.data.ownerName, COMPLETO.ownerName);
    assert.ok(!JSON.stringify(visto.body).includes(COMPLETO.ownerName), "nem no original");
  });

  test("TRI alcance: o aviso chega a quem aceita e alcança, sem o proprietário, e o guincheiro não o lê na OS", async () => {
    const m = await mundo();
    const doP1 = await pessoa(m, "operator", { patios: [m.p1] });
    const doP2 = await pessoa(m, "operator", { patios: [m.p2] });
    const leitor = await pessoa(m, "viewer", "empresa");
    const c = await novaCredencial(m, m.unidade);
    const corpo = { ...COMPLETO, plate: novaPlaca(), legalBasis: "Fundamento sintético" };
    await pedir(m, c, corpo);
    const [pedido] = await linhasDa(m, c);
    await pedir(m, c, { ...corpo, freeText: "outra informação" });
    const avisos = await m.h.admin.$queryRaw<Array<{ recipient_user_id: string; type: string; texto: string }>>`
      SELECT recipient_user_id::text, type, row_to_json(n)::text AS texto FROM notifications n WHERE n.tenant_id = ${m.org}::uuid AND n.source_id::text = ${pedido!.id}`;
    const de = (quem: Pessoa) => avisos.filter((a) => a.recipient_user_id === quem.userId).map((a) => a.type).sort();
    assert.deepEqual(de(doP1), ["authority.removal_new_info", "authority.removal_requested"]);
    assert.deepEqual([de(doP2), de(leitor)], [[], []]);
    for (const aviso of avisos) assert.ok(!aviso.texto.includes(COMPLETO.ownerName) && !aviso.texto.includes("Fundamento sintético"));
    assert.equal((await aceitarRevisado(m, m.gestor, pedido!.id)).status, 200);
    const [ordem] = await m.h.admin.$queryRaw<Array<{ texto: string }>>`SELECT row_to_json(o)::text AS texto FROM work_orders o WHERE id = ${(await linha(m, pedido!.id)).work_order_id}::uuid`;
    assert.ok(!ordem!.texto.includes(COMPLETO.ownerName));
  });

  test("TRI alcance: informação nova de outro pátio, ou sem pátio, avisa sem dizer de quem nem de onde veio", async () => {
    const m = await mundo();
    const plate = novaPlaca();
    const doP1 = await pessoa(m, "operator", { patios: [m.p1] });
    const doP2 = await pessoa(m, "operator", { patios: [m.p2] });
    const a = await novaCredencial(m, m.unidade, "ORGAO-A");
    const b = await novaCredencial(m, await novaUnidade(m.h.admin, m.org, m.p2), "ORGAO-B");
    const c = await novaCredencial(m, await novaUnidade(m.h.admin, m.org, null), "ORGAO-C");
    await pedir(m, a, { ...COMPLETO, plate, location: "RUA-A, 1" });
    await pedir(m, b, { ...COMPLETO, plate, location: "RUA-B, 99" });
    await pedir(m, c, { ...COMPLETO, plate, location: "RUA-C, 77" });
    const [pedido] = await linhasDa(m, a);
    const avisos = await m.h.admin.$queryRaw<Array<{ quem: string; message: string; origem: string | null }>>`
      SELECT recipient_user_id::text AS quem, message, source_id::text AS origem FROM notifications
      WHERE tenant_id = ${m.org}::uuid AND type = 'authority.removal_new_info'`;
    const origens = (quem: Pessoa) => [...new Set(avisos.filter((aviso) => aviso.quem === quem.userId).map((aviso) => aviso.origem))];
    const de = (quem: Pessoa) => avisos.filter((aviso) => aviso.quem === quem.userId).map((aviso) => aviso.message).join("\n");
    assert.equal(avisos.filter((aviso) => aviso.quem === doP1.userId).length, 2, "quem alcança o pedido é avisado das duas chegadas");
    assert.deepEqual(origens(doP1), [pedido!.id], "quem alcança o pedido recebe a referência dele");
    assert.ok(origens(m.gestor).includes(pedido!.id), "quem vê a empresa inteira recebe a referência do pedido");
    assert.deepEqual(origens(doP2), [null], "quem só alcança o que chegou não recebe a referência do pedido de outro pátio");
    assert.ok(de(doP1).includes(plate));
    assert.doesNotMatch(de(doP1), /ORGAO-B|RUA-B|ORGAO-C|RUA-C/);
    assert.match(de(doP2), /ORGAO-B[\s\S]*RUA-B/, "quem alcança o pátio do que chegou lê o que chegou");
    assert.doesNotMatch(de(doP2), /ORGAO-C|RUA-C/);
    assert.match(de(m.gestor), /ORGAO-B[\s\S]*ORGAO-C|ORGAO-C[\s\S]*ORGAO-B/, "quem vê a empresa inteira lê tudo");
  });

  const EM_ANALISE = "under_review";
  const acompanhar = (m: MundoTriagem, credencial: string, callId: string) => noPortal(m, credencial, "GET", `/removals/${callId}/tracking`);

  async function despachar(m: MundoTriagem, os: string): Promise<void> {
    const operador = await pessoa(m, "field_technician", "empresa");
    const viatura = await m.h.admin.vehicle.create({ data: { tenant_id: m.org, plate: novaPlaca(), model: "Guincho" } });
    await m.h.admin.$executeRaw`
      INSERT INTO field_dispatches (tenant_id, work_order_id, operator_user_id, tow_vehicle_id, status, metadata)
      VALUES (${m.org}::uuid, ${os}::uuid, ${operador.userId}::uuid, ${viatura.id}::uuid, 'on_route', '{}'::jsonb)`;
  }

  test("T-G01-01 · Meus chamados abre o mesmo pedido em análise e após o despacho", async () => {
    const m = await mundo();
    const pedido = await entrar(m, m.unidade);
    const alheia = await novaCredencial(m, m.unidade);
    const lista = await noPortal(m, pedido.credential_id, "GET", "/removals");
    assert.equal(lista.status, 200, JSON.stringify(lista.body));
    const item = (lista.body.data.items as Array<{ plate: string; callId: string }>).find(({ plate }) => plate === pedido.plate);
    assert.ok(item, "o pedido criado aparece em Meus chamados");
    const { callId } = item;
    assert.equal(callId, pedido.photo_target_ref);
    assert.notEqual(callId, pedido.id);
    assert.ok(!JSON.stringify(item).includes(pedido.id));

    const antes = await acompanhar(m, pedido.credential_id, callId);
    assert.equal(antes.status, 200, JSON.stringify(antes.body));
    assert.deepEqual([antes.body.data.status, antes.body.data.statusLabel], [EM_ANALISE, "Pedido recebido, em análise"]);
    assert.equal((await aceitarRevisado(m, m.gestor, pedido.id)).status, 200);
    // Book 07 D3: aceito (com OS) e sem guincho já não é "em análise".
    const ACEITO = ["awaiting_tow", "Pedido aceito, aguardando o guincho"];
    const aceito = async () => {
      const { data } = (await acompanhar(m, pedido.credential_id, callId)).body;
      return [data.status, data.statusLabel];
    };
    assert.deepEqual(await aceito(), ACEITO);
    assert.equal((await acompanhar(m, alheia, callId)).status, 404);
    // Despacho em rascunho ainda não é guincho: o órgão continua vendo "aceito".
    const os = (await linha(m, pedido.id)).work_order_id!;
    const operador = await pessoa(m, "field_technician", "empresa");
    await m.h.admin.$executeRaw`
      INSERT INTO field_dispatches (tenant_id, work_order_id, operator_user_id, status, metadata)
      VALUES (${m.org}::uuid, ${os}::uuid, ${operador.userId}::uuid, 'draft', '{}'::jsonb)`;
    assert.deepEqual(await aceito(), ACEITO);
    await m.h.admin.$executeRaw`DELETE FROM field_dispatches WHERE work_order_id = ${os}::uuid`;
    await despachar(m, os);
    const depois = await acompanhar(m, pedido.credential_id, callId);
    assert.equal(depois.status, 200, JSON.stringify(depois.body));
    assert.equal(depois.body.data.status, "on_route");
    assert.ok(!JSON.stringify(depois.body).includes(pedido.id));
    assert.equal((await acompanhar(m, alheia, callId)).status, 404);
  });

  test("T-G01-02 · Referência pública inexistente retorna 404", async () => {
    const m = await mundo();
    const pedido = await entrar(m, m.unidade);
    const inexistente = await acompanhar(m, pedido.credential_id, randomUUID());
    assert.deepEqual(inexistente, {
      status: 404,
      body: { error: { code: "NOT_FOUND", message: "Recurso não encontrado." } },
    });
    assert.deepEqual(await acompanhar(m, pedido.credential_id, pedido.id), inexistente);
  });

  // Dois órgãos, o mesmo veículo, uma OS; e uma terceira credencial que não pediu nada.
  async function doisOrgaos(m: MundoTriagem) {
    const [a, b, terceira] = [await novaCredencial(m, m.unidade), await novaCredencial(m, await novaUnidade(m.h.admin, m.org, m.p2)), await novaCredencial(m, m.unidade)];
    const placa = novaPlaca();
    await pedir(m, a, { ...COMPLETO, plate: placa });
    await pedir(m, b, { plate: placa, freeText: "do segundo" });
    const [[pa], [pb]] = [await linhasDa(m, a), await linhasDa(m, b)];
    return { a, b, terceira, pa: pa!, pb: pb!, placa };
  }
  async function comProcesso(m: MundoTriagem, principal: string): Promise<string> {
    assert.equal((await aceitarRevisado(m, m.gestor, principal)).status, 200);
    const os = (await linha(m, principal)).work_order_id;
    const [processo] = await m.h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, service_order_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at)
      VALUES (${m.org}::uuid, ${m.perfil}::uuid, ${os}::uuid, ${m.p1}::uuid, 'Órgão', true, 'sintético', 'IN_CUSTODY', now()) RETURNING id::text`;
    await m.h.admin.$executeRaw`INSERT INTO impound_releases (tenant_id, process_id) VALUES (${m.org}::uuid, ${processo!.id}::uuid)`;
    return processo!.id;
  }

  test("TRI segundo órgão: acompanhamento", async () => {
    const m = await mundo();
    const { a, b, terceira, pa, pb } = await doisOrgaos(m);
    for (const [c, p] of [[a, pa], [b, pb]] as const) assert.equal((await acompanhar(m, c, p.photo_target_ref)).body.data.status, EM_ANALISE);
    assert.equal((await aceitarRevisado(m, m.gestor, pa.id)).status, 200);
    await despachar(m, (await linha(m, pa.id)).work_order_id!);
    const [doA, doB] = [await acompanhar(m, a, pa.photo_target_ref), await acompanhar(m, b, pb.photo_target_ref)];
    assert.deepEqual([doA.status, doB.status, doB.body.data.status], [200, 200, doA.body.data.status]);
    assert.notEqual(doB.body.data.status, EM_ANALISE);
    assert.deepEqual([(await acompanhar(m, b, pa.photo_target_ref)).status, (await acompanhar(m, terceira, pb.photo_target_ref)).status], [404, 404]);
  });

  test("TRI segundo órgão: liberação", async () => {
    const m = await mundo();
    const { a, b, terceira, pa } = await doisOrgaos(m);
    const processo = await comProcesso(m, pa.id);
    const { PrismaAuthorityReleaseApprovalRepository } = await import("../src/modules/authority/authority-release-approval.repository.js");
    const repositorio = new PrismaAuthorityReleaseApprovalRepository(m.h.client);
    for (const [c, ve] of [[a, true], [b, true], [terceira, false]] as const) {
      assert.equal((await repositorio.listPendingApprovals(m.org, c)).some((p) => p.processId === processo), ve);
      assert.equal((await repositorio.findLinkedRelease(m.org, c, processo)) !== undefined, ve);
    }
  });

  test("TRI segundo órgão: documentos de custódia", async () => {
    const m = await mundo();
    const { a, b, terceira, pa } = await doisOrgaos(m);
    const processo = await comProcesso(m, pa.id);
    const { PrismaAuthorityCustodyDocumentScopeRepository } = await import("../src/modules/authority/authority-custody-document.repository.js");
    const repositorio = new PrismaAuthorityCustodyDocumentScopeRepository(m.h.client);
    assert.deepEqual(await Promise.all([a, b, terceira].map((c) => repositorio.hasProcessAccess(m.org, c, processo))), [true, true, false]);
  });

  test("TRI segundo órgão: depois de juntar", async () => {
    const m = await mundo();
    const { a, b, pa, pb, placa } = await doisOrgaos(m);
    const destino = await entrar(m, m.unidade, { plate: undefined });
    const juntar = () => juntarRevisados(m, m.gestor, pa.id, destino.id);
    const recusado = await juntar();
    assert.deepEqual([recusado.status, recusado.body.error?.reason], [422, "merge_plate_mismatch"], "placa da origem precisa ser nula ou a do destino");
    await noConsole(m, m.gestor, "PATCH", `/${pa.id}/triage`, { expectedUpdatedAt: (await linha(m, pa.id)).updated_at.toISOString(), plate: null });
    await noConsole(m, m.gestor, "PATCH", `/${destino.id}/triage`, { expectedUpdatedAt: (await linha(m, destino.id)).updated_at.toISOString(), plate: placa });
    const r = await juntar();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([(await linha(m, pa.id)).merged_into_id, (await linha(m, pb.id)).merged_into_id], [destino.id, destino.id]);
    assert.ok(JSON.stringify((await linha(m, destino.id)).joined_entries).includes("do segundo"));
    for (const [c, p] of [[a, pa], [b, pb], [destino.credential_id, destino]] as const) assert.equal((await acompanhar(m, c, p.photo_target_ref)).body.data.status, EM_ANALISE);
  });
  test("TRI pátio nulo exige empresa inteira e recusa sem alterar o pedido", async () => {
    const m = await mundo();
    const alvo = await entrar(m, m.unidade);
    const operador = await pessoa(m, "operator", { patios: [m.p1] });
    const antes = await linha(m, alvo.id);
    const r = await noConsole(m, operador, "PATCH", `/${alvo.id}/triage`, { expectedUpdatedAt: antes.updated_at.toISOString(), yardId: null });
    assert.deepEqual([r.status, r.body.error?.reason], [403, "organization_scope_required"]);
    assert.deepEqual(await linha(m, alvo.id), antes);
  });
  test("TRI novidade de outro órgão em outro pátio não aparece nem perde o sinal ao abrir", async () => {
    const m = await mundo();
    const credential = await novaCredencial(m, m.unidade);
    const outroOrgao = await novaCredencial(m, await novaUnidade(m.h.admin, m.org, m.p2));
    const plate = novaPlaca();
    assert.equal((await pedir(m, credential, { ...COMPLETO, plate })).status, 200);
    assert.equal((await pedir(m, outroOrgao, { ...COMPLETO, plate, freeText: "conteúdo protegido" })).status, 200);
    const pedido = (await linhasDa(m, credential))[0]!;
    const antes = await linha(m, pedido.id);
    assert.ok(antes.new_info_at);
    const operador = await pessoa(m, "operator", { patios: [m.p1] });
    const resposta = await noConsole(m, operador, "GET", `/${pedido.id}`);
    assert.equal(resposta.status, 200);
    assert.ok(!JSON.stringify(resposta.body).includes("conteúdo protegido"));
    assert.equal(resposta.body.data.joinedHiddenCount, 1);
    assert.deepEqual((await linha(m, pedido.id)).new_info_at, antes.new_info_at);
  });
  test("TRI detalhe de absorvido não revela principal fora do alcance", async () => {
    const m = await mundo();
    const primeiro = await novaCredencial(m, m.unidade);
    const segundo = await novaCredencial(m, await novaUnidade(m.h.admin, m.org, m.p2));
    const plate = novaPlaca();
    assert.equal((await pedir(m, primeiro, { ...COMPLETO, plate })).status, 200);
    assert.equal((await pedir(m, segundo, { ...COMPLETO, plate })).status, 200);
    const principal = (await linhasDa(m, primeiro))[0]!;
    const absorvido = (await linhasDa(m, segundo))[0]!;
    assert.equal(absorvido.merged_into_id, principal.id);
    const operador = await pessoa(m, "operator", { patios: [m.p2] });
    const resposta = await noConsole(m, operador, "GET", `/${absorvido.id}`);
    assert.equal(resposta.status, 200);
    assert.equal(resposta.body.data.mergedIntoId, null);
  });
  test("TRI leitura de aviso acompanha perda de alcance", async () => {
    const m = await mundo();
    const operador = await pessoa(m, "operator", { patios: [m.p1] });
    const credential = await novaCredencial(m, m.unidade);
    const plate = novaPlaca();
    assert.equal((await pedir(m, credential, { ...COMPLETO, plate })).status, 200);
    const pedido = (await linhasDa(m, credential))[0]!;
    const aviso = await m.h.admin.notification.findFirstOrThrow({ where: { tenant_id: m.org, recipient_user_id: operador.userId, source_id: pedido.id } });
    const ler = () => requestJson(m.h.baseUrl, "/api/v1/notifications", { method: "GET", headers: operador.headers } as never);
    const antes = (await ler()).body.data.find((item: any) => item.id === aviso.id);
    assert.ok(antes.message.includes(plate));
    await gravarAlcance(m.h.admin, m.org, operador.userId, { patios: [m.p2] });
    const depois = await ler();
    assert.equal(depois.status, 200);
    assert.equal(depois.body.data.find((item: any) => item.id === aviso.id), undefined);
    assert.doesNotMatch(JSON.stringify(depois.body.data), new RegExp(`${plate}|${pedido.id}`));
  });
  test("TRI aviso de conteúdo alcançável não referencia principal de outro pátio", async () => {
    const m = await mundo();
    const operador = await pessoa(m, "operator", { patios: [m.p2] });
    const primeiro = await novaCredencial(m, m.unidade);
    const segundo = await novaCredencial(m, await novaUnidade(m.h.admin, m.org, m.p2));
    const plate = novaPlaca();
    assert.equal((await pedir(m, primeiro, { ...COMPLETO, plate })).status, 200);
    assert.equal((await pedir(m, segundo, { ...COMPLETO, plate, freeText: "informação nova" })).status, 200);
    const principal = (await linhasDa(m, primeiro))[0]!;
    const aviso = await m.h.admin.notification.findFirstOrThrow({ where: { tenant_id: m.org, recipient_user_id: operador.userId, type: "authority.removal_new_info" }, orderBy: { created_at: "desc" } });
    assert.equal(aviso.source_id, null);
    assert.equal(aviso.action_url, null);
    assert.doesNotMatch(JSON.stringify({ message: aviso.message, sourceId: aviso.source_id, actionUrl: aviso.action_url, metadata: aviso.metadata }), new RegExp(`${principal.id}|Abra o pedido`));
  });
}
