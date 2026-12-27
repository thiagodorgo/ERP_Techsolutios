import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import { getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

// B-SEG-ORCAMENTO-ESTOQUE-PATIO, PR 1 (estoque) — D-DONO-2212-RODADA-12, item 4: quem é de um pátio vê a quantidade, sem o
// custo; o custo só para quem vê a empresa inteira. Login de verdade, app de produção e PostgreSQL sob papel sem superusuário
// e sem bypass de RLS.
//   T-OE-04 · nenhuma resposta do estoque traz valor ao restrito, e as quantidades são as da empresa inteira;
//   T-OE-05 · o restrito não altera custo nem preço, mas dá entrada, e o custo médio é o mesmo até a última casa.
// As pessoas têm TODAS as permissões do catálogo: o que muda a resposta é só o alcance.
const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;
type Pessoa = { readonly userId: string; readonly headers: Record<string, string> };
type Resposta = { readonly status: number; readonly corpo: Json; readonly texto: string };

// Chave cujo nome fala de dinheiro. `costsVisible` é o aviso, não um valor; `custody...` é quem guarda, não custo.
const CHAVE_DE_VALOR = /cost|price|value|amount|custo(?!d)|preco/i;

function valores(corpo: unknown, caminho = ""): Array<{ readonly caminho: string; readonly valor: unknown }> {
  if (corpo === null || typeof corpo !== "object") return [];
  return Object.entries(corpo).flatMap(([chave, valor]) => {
    const aqui = `${caminho}.${chave}`;
    const deste = CHAVE_DE_VALOR.test(chave) && chave !== "costsVisible" ? [{ caminho: aqui, valor: valor as unknown }] : [];
    return [...deste, ...valores(valor, aqui)];
  });
}

/** O corpo sem os valores e sem o aviso: é o que tem de ser igual para as duas pessoas. */
function semValores(corpo: unknown): unknown {
  if (Array.isArray(corpo)) return corpo.map(semValores);
  if (corpo === null || typeof corpo !== "object") return corpo;
  return Object.fromEntries(Object.entries(corpo).filter(([chave]) => !CHAVE_DE_VALOR.test(chave)).map(([chave, valor]) => [chave, semValores(valor)]));
}

if (!connectionString) {
  test("T-OE-04 e T-OE-05 do estoque exigem DATABASE_URL", { skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let admin: any;
  let org = "";
  let amplo: Pessoa;
  const restritos: Record<string, Pessoa> = {};
  // As mesmas rotas SEM a trava por área: provam que o próprio serviço protege o valor onde a trava também recusa.
  let semTrava = "";
  let servidorSemTrava: Server | undefined;
  let item: Json;
  let entrada: Json;
  let contagem: Json;
  const deOutra = { item: "", movimento: "", contagem: "" };
  // Orçamento (PR 2) — cenários de pátio efetivo da OS.
  const orc = {} as {
    catalogo: string; catalogo2: string; patioA: string; patioB: string; unidadeA: string; unidadeSem: string;
    wos: Record<string, string>; orcs: Record<string, string>; doPatioB: Pessoa; autorB: Pessoa;
  };
  // Números que não aparecem por acaso em id, data ou quantidade.
  const COMPRA = 913.37;
  const VENDA = 1721.53;
  const CUSTO = 457.19;
  const MARCAS = ["913.37", "1721.53", "457.19"];

  async function chamar(quem: Pessoa, metodo: string, caminho: string, corpo?: Json, base = h!.baseUrl): Promise<Resposta> {
    const resposta = await fetch(`${base}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...quem.headers, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: texto ? JSON.parse(texto) : {}, texto };
  }
  const motivo = (resposta: Resposta): string | undefined => resposta.corpo.error?.reason;

  async function gravou(quem: Pessoa, metodo: string, caminho: string, corpo: Json, status = 201): Promise<Json> {
    const resposta = await chamar(quem, metodo, caminho, corpo);
    assert.equal(resposta.status, status, `${metodo} ${caminho}: ${resposta.texto}`);
    return resposta.corpo.data as Json;
  }

  function nadaDeValor(resposta: Resposta, onde: string): void {
    for (const { caminho, valor } of valores(resposta.corpo)) assert.equal(valor, null, `${onde}: ${caminho} é nulo, nunca zero`);
    for (const marca of MARCAS) assert.ok(!resposta.texto.includes(marca), `${onde}: o corpo não traz ${marca}`);
  }

  async function pessoa(nome: string, alcance?: Json): Promise<Pessoa> {
    const novo = await novoUsuario(h!, org, nome, "manager");
    if (alcance) await admin.userAccessScope.create({ data: { tenant_id: org, user_id: novo.userId, created_by: novo.userId, updated_by: novo.userId, ...alcance } });
    const sessao = await entrar(h!, { tenantId: org, email: novo.email, password: novo.password });
    return { userId: novo.userId, headers: portador(sessao.accessToken) };
  }

  const novoSku = (letra: string) => `EST-${letra}-${randomUUID().slice(0, 8)}`.toUpperCase();
  const linhaDoItem = async (id: string): Promise<Json> =>
    ((await admin.$queryRawUnsafe(
      `SELECT to_jsonb(i) - 'updated_at' - 'updated_by' AS linha FROM inventory_items i WHERE id = $1::uuid`, id,
    )) as Json[])[0]!.linha;
  const custoMedio = async (id: string): Promise<string> =>
    ((await admin.$queryRawUnsafe(`SELECT avg_cost::text AS c FROM inventory_items WHERE id = $1::uuid`, id)) as Json[])[0]!.c;
  const contar = async (tabela: "inventory_items" | "stock_movements"): Promise<number> =>
    ((await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${tabela} WHERE tenant_id = $1::uuid`, org)) as Json[])[0]!.n;

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    admin = h.admin;
    const [{ env }, { PERMISSION_CATALOG }, { default: express }, { attachAuthenticatedActor }, estoque] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("express"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/inventory/index.js"),
    ]);
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    const [postura] = (await h.client.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Json[];
    assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false });

    ({ tenantId: org } = await novaOrganizacao(h, "estoque-patio"));
    const { tenantId: outra } = await novaOrganizacao(h, "estoque-outra");
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    const papel = await admin.role.create({ data: { tenant_id: org, key: "manager", name: "Papel manager", scope: "tenant" } });
    for (const chave of PERMISSION_CATALOG) {
      const permissao = await ensurePermission(admin, chave);
      await admin.rolePermission.create({ data: { role_id: papel.id, permission_id: permissao.id } });
    }
    const filial = await admin.branch.create({ data: { tenant_id: org, name: "Filial A", code: `F${randomUUID().slice(0, 6)}`, kind: "SETOR" } });
    const patio = await admin.yard.create({ data: { tenant_id: org, branch_id: filial.id, name: "Pátio A", address: "Rua Um" } });
    restritos["só do pátio A"] = await pessoa("estoque-patio-a", { scope_type: "YARD", yard_id: patio.id });
    restritos["só da filial A"] = await pessoa("estoque-filial-a", { scope_type: "BRANCH", branch_id: filial.id });
    restritos["sem pátio"] = await pessoa("estoque-sem-patio");
    amplo = await pessoa("estoque-empresa", { scope_type: "ORGANIZATION" });

    const app = express();
    app.use(express.json());
    // O serviço de estoque não lê o serviço central: o argumento só cumpre a assinatura.
    for (const criar of [estoque.createInventoryItemRouter, estoque.createStockMovementRouter, estoque.createCycleCountRouter]) {
      app.use("/api/v1", attachAuthenticatedActor(), criar({} as never));
    }
    servidorSemTrava = app.listen(0);
    semTrava = await getBaseUrl(servidorSemTrava);

    item = await gravou(amplo, "POST", "/inventory-items", { sku: novoSku("A"), name: "Cabo", unit: "un", purchase_price: COMPRA, sale_price: VENDA });
    entrada = await gravou(amplo, "POST", "/stock-movements", { item_id: item.id, type: "entrada", quantidade: 10, unit_cost: CUSTO });
    contagem = await gravou(amplo, "POST", "/cycle-counts", {});

    deOutra.item = (await admin.inventoryItem.create({ data: { tenant_id: outra, sku: novoSku("X"), name: "De outra", unit: "un", avg_cost: CUSTO } })).id;
    deOutra.movimento = (await admin.stockMovement.create({
      data: { tenant_id: outra, item_id: deOutra.item, type: "entrada", quantidade_sinalizada: 1, unit_cost: CUSTO },
    })).id;
    const sessaoDeOutra = (await admin.$queryRawUnsafe(`INSERT INTO cycle_counts (tenant_id) VALUES ($1::uuid) RETURNING id::text`, outra)) as Json[];
    deOutra.contagem = sessaoDeOutra[0]!.id;

    // ---- Orçamento (PR 2): pátios, unidade, OSs, pessoas e orçamentos ----
    const catalogo = await admin.serviceCatalog.create({ data: { tenant_id: org, name: "Orçamento sintético" } });
    // 2º catálogo: a chave natural de service_quotes (tenant, work_order, service_catalog, ativo) proíbe um 2º
    // orçamento ativo para a MESMA OS e MESMO catálogo. Os cenários T-OE-02 que reusam as OSs já cobertas em
    // `orc.orcs` usam este catálogo para não colidir.
    const catalogo2 = await admin.serviceCatalog.create({ data: { tenant_id: org, name: "Orçamento sintético 2" } });
    const filialB = await admin.branch.create({ data: { tenant_id: org, name: "Filial B", code: `B${randomUUID().slice(0, 6)}`, kind: "SETOR" } });
    const patioB = await admin.yard.create({ data: { tenant_id: org, branch_id: filialB.id, name: "Pátio B", address: "Rua Dois" } });
    const unidadeA = await admin.authorityUnit.create({ data: { tenant_id: org, kind: "ORGAO", name: "Unidade A", default_yard_id: patio.id } });
    const unidadeSem = await admin.authorityUnit.create({ data: { tenant_id: org, kind: "ORGAO", name: "Unidade sem pátio", default_yard_id: null } });
    const perfilOrc = await admin.jurisdictionProfile.create({
      data: {
        tenant_id: org, name: "Perfil orçamento", scope: "PUBLIC_AGREEMENT", owner_notif_days: 5, notice_edict_day: 10,
        auction_eligible_day: 60, auction_edict_business_days: 15, daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
      },
    });
    const abrirProcesso = async (workOrderId: string | null, yardId: string | null, status = "ACTIVE_CUSTODY") =>
      admin.impoundProcess.create({
        data: {
          tenant_id: org, profile_id: perfilOrc.id, yard_id: yardId, origin_authority: "Autoridade sintética",
          vehicle_plate: `${randomUUID().slice(0, 6).toUpperCase()}`, status,
          regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
          regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
          regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [], custody_seq_head: 1, custody_hash_head: "a".repeat(64),
          ...(workOrderId ? { service_order_id: workOrderId } : {}),
        },
      });
    const novaOs = async (authorityUnitId: string | null, yardId: string | null) =>
      (await admin.workOrder.create({ data: { tenant_id: org, code: `OS${randomUUID().slice(0, 10)}`, title: "OS sintética", authority_unit_id: authorityUnitId, yard_id: yardId } })).id;

    // As situações do §4.6 do plano do Financeiro (pátio efetivo da OS do orçamento). "dois processos" é
    // INATINGÍVEL: o índice parcial único impound_processes_tenant_service_order_key (tenant_id, service_order_id)
    // permite no máx. 1 processo por OS — o ramo defensivo do SQL/JS fica, mas não há fixture para ele.
    const woGuardaB = await novaOs(unidadeA.id, null); // a unidade A sem custódia seria o pátio A;
    await abrirProcesso(woGuardaB, patioB.id, "ACTIVE_CUSTODY"); // 1. a custódia no B vence a unidade A → B
    const woSaiuB = await novaOs(null, null);
    await abrirProcesso(woSaiuB, patioB.id, "RELEASED"); // 2. veículo já saiu → último pátio (B)
    const woAbertoSemPatio = await novaOs(null, null);
    await abrirProcesso(woAbertoSemPatio, null, "IN_REMOVAL"); // 3. aberto sem pátio → nenhum
    const woSocorroA = await novaOs(unidadeA.id, null); // 4. nenhuma custódia → a unidade (pátio A)
    const woSocorroSem = await novaOs(unidadeSem.id, null); // 5. nenhuma custódia e unidade sem pátio → nenhum

    restritos["só do pátio B"] = await pessoa("orc-patio-b", { scope_type: "YARD", yard_id: patioB.id });
    orc.catalogo = catalogo.id;
    orc.catalogo2 = catalogo2.id;
    orc.patioA = patio.id;
    orc.patioB = patioB.id;
    orc.unidadeA = unidadeA.id;
    orc.unidadeSem = unidadeSem.id;
    orc.wos = { guardaB: woGuardaB, saiuB: woSaiuB, abertoSemPatio: woAbertoSemPatio, socorroA: woSocorroA, socorroSem: woSocorroSem };
    orc.doPatioB = restritos["só do pátio B"]!;
    orc.autorB = await pessoa("orc-patio-b-autor", { scope_type: "YARD", yard_id: patioB.id });

    const inserirOrcamento = async (workOrderId: string | null, createdBy: string | null): Promise<string> => {
      const rows = (await admin.$queryRawUnsafe(
        `INSERT INTO service_quotes (tenant_id, service_catalog_id, work_order_id, created_by, frozen_unit_price, frozen_total, quantity, price_source, status)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 100, 100, 1, 'manual', 'draft') RETURNING id::text`,
        org, orc.catalogo, workOrderId, createdBy,
      )) as Json[];
      return rows[0]!.id as string;
    };
    // Um orçamento por situação, todos do autor de empresa inteira (amplo), para a lista e o detalhe.
    orc.orcs = {};
    for (const [situacao, wo] of Object.entries(orc.wos)) {
      orc.orcs[situacao] = await inserirOrcamento(wo, amplo.userId);
    }
  });

  after(async () => {
    servidorSemTrava?.close();
    if (h) await desmontarSessaoReal(h);
  });

  test("T-OE-04 nenhuma resposta do estoque traz valor ao restrito", async (t) => {
    await t.test("leituras: 200, as mesmas quantidades da empresa inteira e todo valor nulo", async () => {
      const leituras = [
        "/inventory-items", `/inventory-items/${item.id}`, "/stock-movements", `/stock-movements/${entrada.id}`,
        "/cycle-counts", `/cycle-counts/${contagem.id}`,
      ];
      for (const caminho of leituras) {
        const inteira = await chamar(amplo, "GET", caminho);
        assert.equal(inteira.status, 200, `${caminho}: ${inteira.texto}`);
        for (const [nome, quem] of Object.entries(restritos)) {
          const resposta = await chamar(quem, "GET", caminho);
          assert.equal(resposta.status, 200, `${nome} · ${caminho}: ${resposta.texto}`);
          nadaDeValor(resposta, `${nome} · ${caminho}`);
          assert.deepEqual(semValores(resposta.corpo), semValores(inteira.corpo), `${nome} · ${caminho}: o resto é igual`);
        }
      }
      // Os campos continuam na resposta, e a quantidade aparece de verdade.
      const doPatio = (await chamar(restritos["só do pátio A"]!, "GET", `/inventory-items/${item.id}`)).corpo.data;
      assert.deepEqual(
        [doPatio.saldo, doPatio.avgCost, doPatio.purchasePrice, doPatio.salePrice, doPatio.costsVisible],
        [10, null, null, null, false],
      );
      // Controle: a empresa inteira vê os números certos.
      const daEmpresa = (await chamar(amplo, "GET", `/inventory-items/${item.id}`)).corpo.data;
      assert.deepEqual(
        [daEmpresa.saldo, daEmpresa.avgCost, daEmpresa.purchasePrice, daEmpresa.salePrice, daEmpresa.costsVisible],
        [10, CUSTO, COMPRA, VENDA, true],
      );
      assert.equal((await chamar(amplo, "GET", `/stock-movements/${entrada.id}`)).corpo.data.unitCost, CUSTO);
    });

    await t.test("gravações abertas: criar, alterar e dar entrada respondem sem valor", async () => {
      for (const [nome, quem] of Object.entries(restritos)) {
        const criado = await chamar(quem, "POST", "/inventory-items", { sku: novoSku("R"), name: "Criado no pátio", unit: "un" });
        assert.equal(criado.status, 201, criado.texto);
        nadaDeValor(criado, `${nome} · criar`);
        const alterado = await chamar(quem, "PATCH", `/inventory-items/${item.id}`, { name: `Cabo ${nome}` });
        assert.equal(alterado.status, 200, alterado.texto);
        assert.equal(alterado.corpo.data.name, `Cabo ${nome}`);
        nadaDeValor(alterado, `${nome} · alterar`);
        const deu = await chamar(quem, "POST", "/stock-movements", { item_id: criado.corpo.data.id, type: "entrada", quantidade: 2, unit_cost: CUSTO });
        assert.equal(deu.status, 201, deu.texto);
        nadaDeValor(deu, `${nome} · entrada`);
      }
      const linha = await linhaDoItem(item.id);
      assert.deepEqual([Number(linha.purchase_price), Number(linha.sale_price), Number(linha.avg_cost)], [COMPRA, VENDA, CUSTO], "mudar o nome não toca em valor");
    });

    await t.test("outra organização responde 404, igual ao inexistente", async () => {
      for (const quem of [restritos["só do pátio A"]!, amplo]) {
        for (const [prefixo, id] of [["/inventory-items", deOutra.item], ["/stock-movements", deOutra.movimento], ["/cycle-counts", deOutra.contagem]] as const) {
          const alheia = await chamar(quem, "GET", `${prefixo}/${id}`);
          const inexistente = await chamar(quem, "GET", `${prefixo}/${randomUUID()}`);
          assert.equal(alheia.status, 404, alheia.texto);
          assert.equal(alheia.texto, inexistente.texto);
        }
        const antes = await linhaDoItem(deOutra.item);
        const alterar = await chamar(quem, "PATCH", `/inventory-items/${deOutra.item}`, { name: "Invadido" });
        assert.equal(alterar.status, 404, alterar.texto);
        // No corpo da entrada o item alheio é referência inválida (400, como sempre foi), também igual ao inexistente.
        const corpo = (id: string) => ({ item_id: id, type: "entrada", quantidade: 1, unit_cost: 1 });
        const entrou = await chamar(quem, "POST", "/stock-movements", corpo(deOutra.item));
        assert.equal(entrou.status, 400, entrou.texto);
        assert.equal(entrou.texto, (await chamar(quem, "POST", "/stock-movements", corpo(randomUUID()))).texto);
        assert.deepEqual(await linhaDoItem(deOutra.item), antes);
      }
    });

    await t.test("o que o plano não abre segue trancado, e a empresa inteira usa", async () => {
      const entradaDaContagem = contagem.entries[0].id as string;
      const trancadas: ReadonlyArray<readonly [string, string, Json?]> = [
        ["GET", "/inventory-items/consumption-ranking"],
        ["GET", `/inventory-items/${item.id}/custody-summary`],
        ["POST", "/inventory-items/abc-recalculate", {}],
        ["POST", `/stock-movements/${entrada.id}/reverse`, {}],
        ["POST", "/cycle-counts", {}],
        ["PATCH", `/cycle-counts/${contagem.id}/entries/${entradaDaContagem}`, { counted_quantity: 1 }],
        ["POST", `/cycle-counts/${contagem.id}/close`, {}],
        ["POST", `/cycle-counts/${contagem.id}/cancel`, {}],
      ];
      const movimentos = await contar("stock_movements");
      for (const [nome, quem] of Object.entries(restritos)) {
        for (const [metodo, caminho, corpo] of trancadas) {
          const resposta = await chamar(quem, metodo, caminho, corpo);
          assert.deepEqual([resposta.status, motivo(resposta)], [403, "area_needs_whole_company"], `${nome} · ${metodo} ${caminho}: ${resposta.texto}`);
          nadaDeValor(resposta, `${nome} · ${metodo} ${caminho}`);
        }
      }
      assert.equal(await contar("stock_movements"), movimentos);
      const ranking = await chamar(amplo, "GET", "/inventory-items/consumption-ranking");
      assert.equal(ranking.status, 200, ranking.texto);
    });

    await t.test("o orçamento abriu pelo recorte, não pela trava de área", async () => {
      const resposta = await chamar(restritos["só do pátio A"]!, "GET", "/service-quotes");
      assert.equal(resposta.status, 200, resposta.texto);
    });

    await t.test("mesmo sem a trava: ranking recusado; estorno e fechamento da contagem sem valor", async () => {
      // A contagem aberta no `before` ainda segura o item: cancelar libera o item para as novas
      // sessões que o `fechar` abre (senão o `open` devolve 409 items_in_open_session).
      assert.equal((await chamar(amplo, "POST", `/cycle-counts/${contagem.id}/cancel`, {})).status, 200);
      const quem = restritos["só do pátio A"]!;
      const ranking = await chamar(quem, "GET", "/inventory-items/consumption-ranking", undefined, semTrava);
      assert.deepEqual([ranking.status, motivo(ranking)], [403, "organization_scope_required"], ranking.texto);
      assert.equal((await chamar(amplo, "GET", "/inventory-items/consumption-ranking", undefined, semTrava)).status, 200);

      const alvo = await gravou(amplo, "POST", "/stock-movements", { item_id: item.id, type: "saida", quantidade: 1, unit_cost: CUSTO });
      const estorno = await chamar(quem, "POST", `/stock-movements/${alvo.id}/reverse`, {}, semTrava);
      assert.equal(estorno.status, 201, estorno.texto);
      assert.equal(estorno.corpo.data.movements.length, 1);
      nadaDeValor(estorno, "estorno");

      const fechar = async (pessoaQueFecha: Pessoa) => {
        const sessao = await gravou(amplo, "POST", "/cycle-counts", {});
        const linha = sessao.entries.find((entry: Json) => entry.itemId === item.id);
        await gravou(amplo, "PATCH", `/cycle-counts/${sessao.id}/entries/${linha.id}`, { counted_quantity: linha.systemQuantity + 1 }, 200);
        return chamar(pessoaQueFecha, "POST", `/cycle-counts/${sessao.id}/close`, {}, semTrava);
      };
      const fechada = await fechar(quem);
      assert.equal(fechada.status, 200, fechada.texto);
      assert.equal(fechada.corpo.data.totalVarianceValue, null);
      nadaDeValor(fechada, "fechamento");
      const daEmpresa = await fechar(amplo);
      assert.equal(daEmpresa.corpo.data.totalVarianceValue, CUSTO, "a empresa inteira vê o total da diferença");
    });
  });

  test("T-OE-05 restrito não altera custo, mas dá entrada", async (t) => {
    await t.test("cadastro com custo ou preço, até nulo: 403, item igual e nada criado", async () => {
      const corpos: Json[] = [
        { purchase_price: 1 }, { purchasePrice: 1 }, { sale_price: 1 }, { salePrice: 1 }, { purchase_price: null }, { salePrice: null },
        { avg_cost: 1 }, { avgCost: 0 },
      ];
      const antes = await linhaDoItem(item.id);
      const itens = await contar("inventory_items");
      for (const [nome, quem] of Object.entries(restritos)) {
        for (const corpo of corpos) {
          const alterar = await chamar(quem, "PATCH", `/inventory-items/${item.id}`, { name: "Não pode gravar", ...corpo });
          assert.deepEqual([alterar.status, motivo(alterar)], [403, "cost_fields_forbidden"], `${nome} · ${JSON.stringify(corpo)}: ${alterar.texto}`);
          const criar = await chamar(quem, "POST", "/inventory-items", { sku: novoSku("N"), name: "Não nasce", unit: "un", ...corpo });
          assert.deepEqual([criar.status, motivo(criar)], [403, "cost_fields_forbidden"], `${nome} · ${JSON.stringify(corpo)}: ${criar.texto}`);
          nadaDeValor(criar, "recusa");
        }
      }
      assert.deepEqual(await linhaDoItem(item.id), antes);
      assert.equal(await contar("inventory_items"), itens);
    });

    await t.test("só a entrada passa: saída, consumo, ajuste e vínculo são recusados sem gravar", async () => {
      const antes = await linhaDoItem(item.id);
      const movimentos = await contar("stock_movements");
      for (const quem of Object.values(restritos)) {
        for (const type of ["saida", "consumo", "ajuste", "link", "unlink"]) {
          const resposta = await chamar(quem, "POST", "/stock-movements", { item_id: item.id, type, quantidade: 1, unit_cost: 9, reason: "teste" });
          assert.deepEqual([resposta.status, motivo(resposta)], [403, "organization_scope_required"], `${type}: ${resposta.texto}`);
        }
        const semCusto = await chamar(quem, "POST", "/stock-movements", { item_id: item.id, type: "entrada", quantidade: 1 });
        assert.deepEqual([semCusto.status, motivo(semCusto)], [400, "entrada_requires_unit_cost"]);
        const negativa = await chamar(quem, "POST", "/stock-movements", { item_id: item.id, type: "entrada", quantidade: -1, unit_cost: 9 });
        assert.equal(negativa.status, 400, negativa.texto);
      }
      assert.equal(await contar("stock_movements"), movimentos);
      assert.deepEqual(await linhaDoItem(item.id), antes);
    });

    await t.test("a entrada do restrito dá o mesmo custo médio que a da empresa inteira, até a última casa", async () => {
      const medias: string[] = [];
      for (const quem of [amplo, restritos["só do pátio A"]!]) {
        const novo = await gravou(amplo, "POST", "/inventory-items", { sku: novoSku("M"), name: "Média", unit: "un" });
        await gravou(quem, "POST", "/stock-movements", { item_id: novo.id, type: "entrada", quantidade: 10, unit_cost: 10 });
        await gravou(quem, "POST", "/stock-movements", { item_id: novo.id, type: "entrada", quantidade: 5, unit_cost: 20 });
        medias.push(await custoMedio(novo.id));
      }
      // (10 × 10 + 5 × 20) / 15, com as 6 casas da coluna.
      assert.deepEqual(medias, ["13.333333", "13.333333"]);
    });
  });

  test("T-OE-01 orçamento de outro pátio é igual a inexistente", async (t) => {
    const alheio = orc.orcs.guardaB!;
    const doPatioA = restritos["só do pátio A"]!;

    await t.test("a lista não traz o orçamento do pátio B", async () => {
      const lista = await chamar(doPatioA, "GET", "/service-quotes");
      assert.equal(lista.status, 200, lista.texto);
      const ids = ((lista.corpo as Json).items as Json[]).map((q) => q.id as string);
      assert.ok(!ids.includes(alheio), "pátio A não lista o orçamento guardado no pátio B");
      const inteira = await chamar(amplo, "GET", "/service-quotes");
      assert.ok(((inteira.corpo as Json).items as Json[]).some((q) => q.id === alheio), "a empresa inteira lista");
    });

    await t.test("ler, mexer, situação, aprovar, compartilhar e itens dão o 404 do inexistente", async () => {
      const acoes: ReadonlyArray<readonly [string, string, Json?]> = [
        ["GET", ""],
        ["PATCH", "", { quantity: 2 }],
        ["PATCH", "/status", { status: "approved" }],
        ["POST", "/approve", {}],
        ["POST", "/share", {}],
        ["GET", "/items"],
        ["POST", "/items", { description: "x", source: "manual", quantity: 1, unit_amount: 10, currency: "BRL" }],
        ["PATCH", "/items/00000000-0000-0000-0000-000000000000", { quantity: 2 }],
        ["DELETE", "/items/00000000-0000-0000-0000-000000000000"],
      ];
      for (const [metodo, sufixo, corpo] of acoes) {
        const alheia = await chamar(doPatioA, metodo, `/service-quotes/${alheio}${sufixo}`, corpo);
        const inexistente = await chamar(doPatioA, metodo, `/service-quotes/${randomUUID()}${sufixo}`, corpo);
        assert.equal(alheia.status, inexistente.status, `${metodo} ${sufixo}: alheia=${alheia.texto} inexistente=${inexistente.texto}`);
        assert.equal(alheia.texto, inexistente.texto, `${metodo} ${sufixo}: resposta ≠ inexistente`);
      }
    });

    await t.test("aprovar o alheio não cria OS", async () => {
      const contarOs = async () => ((await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM work_orders WHERE tenant_id = $1::uuid`, org)) as Json[])[0]!.n as number;
      const antes = await contarOs();
      const r = await chamar(doPatioA, "POST", `/service-quotes/${alheio}/approve`, {});
      assert.equal(r.status, 404, r.texto);
      assert.equal(await contarOs(), antes, "nenhuma OS nasceu");
    });
  });

  test("T-OE-02 o autor não perde o próprio orçamento", async (t) => {
    const autor = orc.autorB;
    const colega = orc.doPatioB;
    const inserir = async (workOrderId: string | null, createdBy: string | null): Promise<string> =>
      ((await admin.$queryRawUnsafe(
        `INSERT INTO service_quotes (tenant_id, service_catalog_id, work_order_id, created_by, frozen_unit_price, frozen_total, quantity, price_source, status)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 100, 100, 1, 'manual', 'draft') RETURNING id::text`,
        org, orc.catalogo2, workOrderId, createdBy,
      )) as Json[])[0]!.id as string;
    // Orçamento JÁ APROVADO: a OS nasceu da aprovação (created_work_order_id), o work_order_id segue nulo.
    const inserirAprovado = async (createdWorkOrderId: string | null, createdBy: string | null): Promise<string> =>
      ((await admin.$queryRawUnsafe(
        `INSERT INTO service_quotes (tenant_id, service_catalog_id, work_order_id, created_work_order_id, created_by, frozen_unit_price, frozen_total, quantity, price_source, status)
         VALUES ($1::uuid, $2::uuid, NULL, $3::uuid, $4::uuid, 100, 100, 1, 'manual', 'approved') RETURNING id::text`,
        org, orc.catalogo2, createdWorkOrderId, createdBy,
      )) as Json[])[0]!.id as string;

    await t.test("rascunho sem OS: o autor vê, o colega do mesmo pátio não", async () => {
      const semOs = await gravou(autor, "POST", "/service-quotes", { service_catalog_id: orc.catalogo, quantity: 1, price_source: "manual", unit_price: 100, currency: "BRL" });
      assert.equal((await chamar(autor, "GET", `/service-quotes/${semOs.id}`)).status, 200);
      assert.equal((await chamar(colega, "GET", `/service-quotes/${semOs.id}`)).status, 404, "colega do mesmo pátio não vê o rascunho sem OS");
    });

    await t.test("orçamento de OS sem pátio: só o autor vê", async () => {
      const semPatio = await inserir(orc.wos.abertoSemPatio, autor.userId);
      assert.equal((await chamar(autor, "GET", `/service-quotes/${semPatio}`)).status, 200);
      assert.equal((await chamar(colega, "GET", `/service-quotes/${semPatio}`)).status, 404);
    });

    await t.test("veículo guardado no pátio B: passa aos do pátio B, não ao pátio A", async () => {
      const noB = await inserir(orc.wos.guardaB, autor.userId);
      assert.equal((await chamar(autor, "GET", `/service-quotes/${noB}`)).status, 200);
      assert.equal((await chamar(colega, "GET", `/service-quotes/${noB}`)).status, 200);
      assert.equal((await chamar(restritos["só do pátio A"]!, "GET", `/service-quotes/${noB}`)).status, 404);
    });

    await t.test("aprovado: a OS nova sem pátio fica só do autor", async () => {
      const aprovadoSemPatio = await inserirAprovado(orc.wos.abertoSemPatio, autor.userId);
      assert.equal((await chamar(autor, "GET", `/service-quotes/${aprovadoSemPatio}`)).status, 200);
      assert.equal((await chamar(colega, "GET", `/service-quotes/${aprovadoSemPatio}`)).status, 404, "a OS nova ainda não tem pátio");
    });

    await t.test("aprovado: a OS nova guardada no pátio B passa aos do pátio B", async () => {
      const aprovadoNoB = await inserirAprovado(orc.wos.guardaB, autor.userId);
      assert.equal((await chamar(autor, "GET", `/service-quotes/${aprovadoNoB}`)).status, 200);
      assert.equal((await chamar(colega, "GET", `/service-quotes/${aprovadoNoB}`)).status, 200);
      assert.equal((await chamar(restritos["só do pátio A"]!, "GET", `/service-quotes/${aprovadoNoB}`)).status, 404);
    });

    await t.test("criar com OS fora do alcance: 404 work_order_not_found e nada nasce", async () => {
      const contarOrc = async () => ((await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM service_quotes WHERE tenant_id = $1::uuid`, org)) as Json[])[0]!.n as number;
      const antes = await contarOrc();
      const fora = await chamar(autor, "POST", "/service-quotes", { service_catalog_id: orc.catalogo, work_order_id: orc.wos.socorroA, quantity: 1, price_source: "manual", unit_price: 100, currency: "BRL" });
      assert.deepEqual([fora.status, motivo(fora)], [404, "work_order_not_found"], fora.texto);
      assert.equal(await contarOrc(), antes, "nada gravado");
    });
  });

  test("T-OE-03 lista e detalhe usam a mesma regra de pátio", async () => {
    const pessoas: Pessoa[] = [restritos["só do pátio A"]!, orc.doPatioB, restritos["sem pátio"]!];
    for (const quem of pessoas) {
      const lista = await chamar(quem, "GET", "/service-quotes");
      assert.equal(lista.status, 200, lista.texto);
      const ids = new Set(((lista.corpo as Json).items as Json[]).map((q) => q.id as string));
      for (const [situacao, id] of Object.entries(orc.orcs)) {
        const naLista = ids.has(id);
        const det = await chamar(quem, "GET", `/service-quotes/${id}`);
        assert.equal(det.status === 200, naLista, `${situacao}: lista=${naLista} detalhe=${det.status} (${det.texto})`);
      }
    }
    const inteira = await chamar(amplo, "GET", "/service-quotes");
    const idsInteira = new Set(((inteira.corpo as Json).items as Json[]).map((q) => q.id as string));
    for (const id of Object.values(orc.orcs)) assert.ok(idsInteira.has(id), "a empresa inteira lista todas as situações");
  });

  test("troca para equipamento limpa preços no banco, sem permitir alteração indireta pelo pátio", async () => {
    const criado = await gravou(amplo, "POST", "/inventory-items", { sku: novoSku("E"), name: "Conversão", unit: "un", itemType: "product", purchasePrice: COMPRA, salePrice: VENDA });
    const negada = await chamar(restritos["só do pátio A"]!, "PATCH", `/inventory-items/${criado.id}`, { itemType: "equipment" });
    assert.equal(negada.status, 403, negada.texto);
    const antes = await linhaDoItem(criado.id);
    assert.deepEqual([antes.item_type, Number(antes.purchase_price), Number(antes.sale_price)], ["product", COMPRA, VENDA]);
    const alterada = await chamar(amplo, "PATCH", `/inventory-items/${criado.id}`, { itemType: "equipment", purchasePrice: null, salePrice: null });
    assert.equal(alterada.status, 200, alterada.texto);
    const linha = await linhaDoItem(criado.id);
    assert.deepEqual([linha.item_type, linha.purchase_price, linha.sale_price], ["equipment", null, null]);
    const lida = await chamar(amplo, "GET", `/inventory-items/${criado.id}`);
    assert.equal(lida.status, 200, lida.texto);
    assert.deepEqual([lida.corpo.data.itemType, lida.corpo.data.purchasePrice, lida.corpo.data.salePrice], ["equipment", null, null]);
  });

  test("falha ao ler o alcance: 503, nunca 'vê tudo'", async () => {
    const { resolveCostsVisibleForActor } = await import("../src/modules/inventory/inventory.service.js");
    const global = globalThis as { prisma?: unknown };
    const original = global.prisma;
    global.prisma = { $transaction: async () => { throw new Error("banco fora"); } };
    try {
      await assert.rejects(resolveCostsVisibleForActor({ tenantId: org, userId: amplo.userId }), { statusCode: 503, reason: "access_scope_unavailable" });
    } finally {
      global.prisma = original;
    }
  });
}
