import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { DomainEventName } from "../src/infra/events/domain-event.types.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  novoUsuario,
  portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// B-SEG-USUARIO-ALVO B0 — tempo real do campo e sino com servidor real, login real e alcance gravado no Postgres, sob
// papel sem superusuário e sem bypass de RLS. Duas organizações, dois pátios. O evento sai pelo publicador de verdade.
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-SEG-USUARIO-ALVO B0 exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Alcance = "empresa" | "nenhum" | { readonly patio: string };
  type Leitor = { readonly userId: string; readonly headers: Record<string, string> };
  let harness: SessaoRealHarness | undefined;
  let montagem: ReturnType<typeof montar> | undefined;
  const mundo = () => (montagem ??= montar());
  after(async () => {
    await montagem?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  async function gravarAlcance(h: SessaoRealHarness, org: string, userId: string, alcance: Alcance): Promise<void> {
    await h.admin.userAccessScope.deleteMany({ where: { tenant_id: org, user_id: userId } });
    if (alcance === "nenhum") return;
    const base = { tenant_id: org, user_id: userId, created_by: userId, updated_by: userId };
    await h.admin.userAccessScope.create({
      data: alcance === "empresa" ? { ...base, scope_type: "ORGANIZATION" } : { ...base, scope_type: "YARD", yard_id: alcance.patio },
    });
  }

  async function montar() {
    const h = (harness = await montarSessaoReal(connectionString!));
    const org = (await novaOrganizacao(h, "difusao-1")).tenantId;
    const outraOrg = (await novaOrganizacao(h, "difusao-2")).tenantId;
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    for (const [tenant_id, key] of [[org, "manager"], [org, "tenant_admin"], [org, "field_technician"], [outraOrg, "manager"]] as const) {
      const role = (await h.admin.role.findFirst({ where: { tenant_id, key } })) ??
        (await h.admin.role.create({ data: { tenant_id, key, name: `Papel ${key}`, scope: "tenant" } }));
      for (const chave of ROLE_PERMISSIONS[key]) {
        const permission = await ensurePermission(h.admin, chave);
        await h.admin.rolePermission.createMany({ data: [{ role_id: role.id, permission_id: permission.id }], skipDuplicates: true });
      }
    }
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const patio = async (nome: string) => {
      const branch_id = await insertFilialSql(h.admin, org, { name: `Filial ${nome}` });
      return (await h.admin.yard.create({ data: { tenant_id: org, branch_id, name: nome, address: "Rua Sintética" } })).id;
    };
    const [y1, y2] = [await patio("Pátio 1"), await patio("Pátio 2")];
    const unidade = await h.admin.authorityUnit.create({ data: { tenant_id: org, kind: "UOP", name: "Unidade 1", default_yard_id: y1 } });
    const os = (await h.admin.workOrder.create({
      data: { tenant_id: org, code: `DIF-${randomUUID().slice(0, 8)}`, title: "OS do pátio 1", authority_unit_id: unidade.id },
    })).id;
    const pessoa = async (nome: string, papel: string, alcance: Alcance): Promise<string> => {
      const { userId } = await novoUsuario(h, org, nome, papel);
      await gravarAlcance(h, org, userId, alcance);
      return userId;
    };
    const leitor = async (nome: string, papel: string, alcance: Alcance, tenantId = org): Promise<Leitor> => {
      const novo = await novoUsuario(h, tenantId, nome, papel);
      await gravarAlcance(h, tenantId, novo.userId, alcance);
      const sessao = await entrar(h, { tenantId, email: novo.email, password: novo.password });
      return { userId: novo.userId, headers: portador(sessao.accessToken) };
    };
    return {
      h, org, outraOrg, y1, y2, os,
      a: await pessoa("tecnico-a", "field_technician", { patio: y1 }),
      a2: await pessoa("tecnico-a2", "field_technician", { patio: y1 }),
      b: await pessoa("tecnico-b", "field_technician", { patio: y2 }),
      doY1: await leitor("gestor-y1", "manager", { patio: y1 }),
      daEmpresa: await leitor("gestor-empresa", "manager", "empresa"),
      administrador: await leitor("administrador", "tenant_admin", "nenhum"),
      semAlcance: await leitor("gestor-sem", "manager", "nenhum"),
      deFora: await leitor("gestor-fora", "manager", "empresa", outraOrg),
    };
  }

  async function publicar(org: string, name: DomainEventName, payload: Record<string, unknown>, actorId: string): Promise<string> {
    const { publishDomainEvent } = await import("../src/infra/events/domain-event.publisher.js");
    const fila = { enqueue: async () => ({ id: "fila" }) } as never;
    return (await publishDomainEvent(name, payload, { tenantId: org, actorId }, { queue: fila })).event.id;
  }

  // Sem espera fixa: quem chama publica por último um evento que o leitor recebe, e lê até ele.
  async function abrirStream(baseUrl: string, quem: Leitor) {
    const controle = new AbortController();
    const resposta = await fetch(`${baseUrl}/api/v1/operations/field-events/stream`, { headers: quem.headers, signal: controle.signal });
    assert.equal(resposta.status, 200);
    const leitor = resposta.body!.getReader();
    const texto = new TextDecoder();
    let sobra = "";
    return {
      async ate(sentinela: string): Promise<any[]> {
        const recebidos: any[] = [];
        for (;;) {
          const fim = sobra.indexOf("\n\n");
          if (fim < 0) {
            const { done, value } = await leitor.read();
            assert.ok(!done, "o stream fechou antes da sentinela");
            sobra += texto.decode(value, { stream: true });
            continue;
          }
          const bloco = sobra.slice(0, fim);
          sobra = sobra.slice(fim + 2);
          if (!bloco.startsWith("event: field_ops_event")) continue;
          recebidos.push(JSON.parse(/^data: (.*)$/m.exec(bloco)![1]!));
          if (recebidos.at(-1).id === sentinela) return recebidos;
        }
      },
      fechar: () => controle.abort(),
    };
  }

  test("postura: papel sem superusuário e sem bypass de RLS", async () => {
    const { h } = await mundo();
    assert.deepEqual(
      await h.client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      [{ rolsuper: false, rolbypassrls: false }],
    );
  });

  test("T-USR-75 e T-USR-80 tempo real: só evento de pessoa que o leitor alcança, e sem quem agiu", { timeout: 120_000 }, async () => {
    const m = await mundo();
    const base = m.h.baseUrl;
    const leitores = { doY1: m.doY1, daEmpresa: m.daEmpresa, administrador: m.administrador, semAlcance: m.semAlcance, deFora: m.deFora };
    const streams = new Map<string, Awaited<ReturnType<typeof abrirStream>>>();
    const ids = (eventos: any[]) => eventos.map((e) => e.id);
    try {
      for (const [nome, quem] of Object.entries(leitores)) streams.set(nome, await abrirStream(base, quem));
      const despacho = { entity_type: "field_dispatch", entity_id: randomUUID(), work_order_id: m.os };
      const posicao = (operator_user_id: string) => ({ entity_type: "field_operator_location", entity_id: randomUUID(), operator_user_id, source: "mobile" });
      const daOrg = (name: DomainEventName, payload: Record<string, unknown>) => publicar(m.org, name, payload, m.b);

      const trocaBparaA = await daOrg("field_dispatch.reassigned", { ...despacho, operator_user_id: m.a, previous_operator_user_id: m.b });
      const posicaoB = await daOrg("field_location.updated", posicao(m.b));
      const criadoB = await daOrg("field_dispatch.created", { ...despacho, operator_user_id: m.b, status: "assigned" });
      const trocaAparaA2 = await daOrg("field_dispatch.reassigned", { ...despacho, operator_user_id: m.a2, previous_operator_user_id: m.a });
      const criadoA = await daOrg("field_dispatch.created", { ...despacho, operator_user_id: m.a, status: "assigned", x_user_id: m.b });
      const mudou = await daOrg("field_dispatch.status_changed", { ...despacho, operator_user_id: m.a, from_status: "assigned", to_status: "accepted" });
      const cancelado = await daOrg("field_dispatch.cancelled", { ...despacho, operator_user_id: m.a, from_status: "accepted", to_status: "cancelled" });
      const daOs = await daOrg("work_order.status_changed", { entity_type: "work_order", entity_id: m.os, code: "X", from_status: "open", to_status: "assigned" });
      const posicaoA = await daOrg("field_location.updated", posicao(m.a));

      const vistosY1 = await streams.get("doY1")!.ate(posicaoA);
      assert.deepEqual(ids(vistosY1), [trocaAparaA2, criadoA, mudou, cancelado, daOs, posicaoA]);
      assert.doesNotMatch(JSON.stringify(vistosY1), new RegExp(m.b), "o identificador de quem é do outro pátio não chega");
      const todos = [trocaBparaA, posicaoB, criadoB, trocaAparaA2, criadoA, mudou, cancelado, daOs, posicaoA];
      const { FIELD_OPS_REALTIME_ALLOWLIST } = await import("../src/modules/field-ops-realtime/field-ops-realtime.broker.js");
      for (const nome of ["daEmpresa", "administrador"]) {
        const vistos = await streams.get(nome)!.ate(posicaoA);
        assert.deepEqual(ids(vistos), todos, nome);
        for (const e of vistos) {
          assert.deepEqual(Object.keys(e).sort(), ["correlationId", "id", "name", "occurredAt", "payload", "tenantId"], nome);
          const lista = FIELD_OPS_REALTIME_ALLOWLIST[e.name as keyof typeof FIELD_OPS_REALTIME_ALLOWLIST];
          assert.deepEqual(Object.keys(e.payload).sort(), [...lista.publicas, ...lista.identidades].sort(), e.name);
        }
      }

      // Sem alcance gravado, só a própria posição.
      const propria = await daOrg("field_location.updated", posicao(m.semAlcance.userId));
      assert.deepEqual(ids(await streams.get("semAlcance")!.ate(propria)), [propria]);
      // A outra organização só recebe o que é dela.
      const deFora = await publicar(m.outraOrg, "field_location.updated", posicao(m.deFora.userId), m.deFora.userId);
      assert.deepEqual(ids(await streams.get("deFora")!.ate(deFora)), [deFora]);

      // O alcance é lido a cada evento: a pessoa passou ao pátio do leitor, e ele a vê sem reconectar; saiu, deixa de ver.
      await gravarAlcance(m.h, m.org, m.b, { patio: m.y1 });
      const agoraVe = await daOrg("field_location.updated", posicao(m.b));
      assert.deepEqual(ids(await streams.get("doY1")!.ate(agoraVe)), [agoraVe]);
      await gravarAlcance(m.h, m.org, m.b, { patio: m.y2 });
      await daOrg("field_location.updated", posicao(m.b));
      const fim = await daOrg("field_location.updated", posicao(m.a));
      assert.deepEqual(ids(await streams.get("doY1")!.ate(fim)), [fim]);
    } finally {
      for (const stream of streams.values()) stream.fechar();
      await gravarAlcance(m.h, m.org, m.b, { patio: m.y2 });
    }
  });

  test("T-USR-83 sino: o aviso não grava nem mostra quem agiu, nem o que já estava gravado", async () => {
    const m = await mundo();
    const { createDefaultNotificationService } = await import("../src/modules/notifications/notification.service.js");
    const runId = randomUUID();
    await (await createDefaultNotificationService()).createFromDomainEvent({
      id: randomUUID(), name: "checklist_run.completed", tenantId: m.org, actorId: m.b, correlationId: randomUUID(),
      occurredAt: new Date().toISOString(), payload: { runId, templateId: randomUUID(), status: "completed" },
    });
    const novo = await m.h.admin.notification.findFirstOrThrow({ where: { tenant_id: m.org, recipient_user_id: m.doY1.userId, source_id: runId } });
    assert.equal((novo.metadata as Record<string, unknown>).runId, runId);
    assert.equal("actorId" in (novo.metadata as object), false, "não grava quem agiu");

    const antigo = await m.h.admin.notification.create({
      data: { tenant_id: m.org, recipient_user_id: m.doY1.userId, type: "checklist_run.completed", title: "Aviso", message: "Antigo", metadata: { runId, actorId: m.b } },
    });
    const lista = await requestJson(m.h.baseUrl, "/api/v1/notifications", { headers: m.doY1.headers });
    assert.equal(lista.status, 200);
    const avisos = new Map((lista.body.data as any[]).map((aviso) => [aviso.id, aviso]));
    assert.deepEqual(avisos.get(antigo.id).metadata, { runId });
    assert.equal(avisos.get(novo.id).metadata.runId, runId);
    const lido = await requestJson(m.h.baseUrl, `/api/v1/notifications/${antigo.id}/read`, { method: "POST", headers: m.doY1.headers });
    assert.deepEqual([lido.status, lido.body.data.metadata], [200, { runId }]);
    assert.doesNotMatch(JSON.stringify([lista.body, lido.body]), new RegExp(m.b));
  });
}
