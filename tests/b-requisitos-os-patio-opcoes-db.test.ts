import { completeQuoteFields } from "./helpers/service-quote-complete.js";
import "dotenv/config";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, novaPessoa, type Alcance, type Pessoa } from "./helpers/work-order-yard.js";

// B-REQUISITOS-DE-CRIACAO — a lista de pátios da tela é a conta da própria criação: o que ela mostra, a criação aceita; o que
// ela não mostra, a criação recusa. Sessão real, alcance gravado, papel sem superusuário e sem bypass de RLS.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-REQUISITOS-DE-CRIACAO (opções) exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  test("T-12 as opções são os pátios que a criação aceita", { timeout: 120_000 }, async () => {
    const arnes = (h = await montarSessaoReal(connectionString));
    const { admin } = arnes;
    const org = (await novaOrganizacao(arnes, "os-opcoes-1")).tenantId;
    const outraOrg = (await novaOrganizacao(arnes, "os-opcoes-2")).tenantId;
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const [filial, filial2] = [await insertFilialSql(admin, org), await insertFilialSql(admin, org)];
    const patio = async (branch_id: string, name: string, active = true) =>
      (await admin.yard.create({ data: { tenant_id: org, branch_id, name, address: "Rua Sintética", active } })).id;
    const [norte, agua, sul] = [await patio(filial, "Norte"), await patio(filial, "Água Branca"), await patio(filial2, "Sul")];
    const inativo = await patio(filial, "Desativado", false);
    const { yardId: fora } = await garantirPatioDaOs(admin, outraOrg);
    const todos = [norte, agua, sul, inativo, fora];

    const chamar = (quem: Pessoa, method: string, caminho: string, body?: Record<string, unknown>) =>
      requestJson(arnes.baseUrl, `/api/v1${caminho}`, { method, headers: quem.headers, ...(body ? { body } : {}) });
    const opcoes = (quem: Pessoa) => chamar(quem, "GET", "/work-orders/options/yards");
    const opcao = { norte: { id: norte, name: "Norte" }, agua: { id: agua, name: "Água Branca" }, sul: { id: sul, name: "Sul" } };

    const casos: ReadonlyArray<readonly [string, string, Alcance, ReadonlyArray<{ id: string; name: string }>]> = [
      ["dois pátios, um desativado", "operator", { patios: [sul, inativo] }, [opcao.sul]],
      ["filial", "manager", { filiais: [filial] }, [opcao.agua, opcao.norte]],
      ["empresa inteira", "field_dispatcher", "empresa", [opcao.agua, opcao.norte, opcao.sul]],
      ["sem acesso gravado", "operator", "nenhum", []],
    ];
    for (const [nome, papel, alcance, esperadas] of casos) {
      const quem = await novaPessoa(arnes, org, papel, alcance);
      const r = await opcoes(quem);
      assert.deepEqual([r.status, r.body], [200, { data: { yards: esperadas } }], nome);
      for (const yard_id of todos) {
        const criacao = await chamar(quem, "POST", "/work-orders", { service_details: { is_vehicle: false }, title: "OS sintética", yard_id });
        const oferecida = esperadas.some((yard) => yard.id === yard_id);
        assert.deepEqual([criacao.status, criacao.body.error?.reason], oferecida ? [201, undefined] : [422, "yard_not_available"], `${nome}: ${yard_id}`);
      }
    }

    // O Financeiro não cria OS, mas aprova o orçamento que a cria: também escolhe o pátio.
    const financeiro = await novaPessoa(arnes, org, "finance", "empresa");
    const lista = await opcoes(financeiro);
    assert.deepEqual([lista.status, lista.body], [200, { data: { yards: [opcao.agua, opcao.norte, opcao.sul] } }]);
    assert.equal((await chamar(financeiro, "POST", "/work-orders", { service_details: { is_vehicle: false }, title: "OS sintética", yard_id: sul })).status, 403);
    const catalogo = await admin.serviceCatalog.create({ data: { tenant_id: org, name: "Serviço sintético", is_vehicle_service: true } });
    const quote = await admin.serviceQuote.create({ data: { ...completeQuoteFields(sul), tenant_id: org, service_catalog_id: catalogo.id, frozen_unit_price: 10, frozen_total: 10 } });
    assert.equal((await chamar(financeiro, "POST", `/service-quotes/${quote.id}/approve`, { expected_version: 1 })).status, 200);
    const { created_work_order_id } = await admin.serviceQuote.findUniqueOrThrow({ where: { id: quote.id } });
    assert.equal((await admin.workOrder.findUniqueOrThrow({ where: { id: created_work_order_id! } })).yard_id, sul);

    // Sem nenhuma das duas permissões, a lista não abre, mesmo com a empresa inteira.
    const tecnico = await novaPessoa(arnes, org, "field_technician", "empresa");
    assert.equal((await opcoes(tecnico)).status, 403);
  });
}
