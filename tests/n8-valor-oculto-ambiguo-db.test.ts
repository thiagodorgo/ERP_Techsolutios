import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

// P-VOTOS-2512-2 — o custo do estoque só aparece para quem vê a empresa inteira (D-DONO-2212-RODADA-12, item 4); pedido e
// cotação de compra são a mesma informação por outra porta. Login de verdade, app de produção, PostgreSQL sob papel sem
// superusuário e sem bypass de RLS. As pessoas têm TODAS as permissões do catálogo: só o alcance muda a resposta.
const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;
type Pessoa = { readonly userId: string; readonly headers: Record<string, string> };
type Resposta = { readonly status: number; readonly corpo: Json; readonly texto: string };

const CHAVES_DE_VALOR = new Set(["unitValue", "frozenUnitPrice", "total", "frozenTotal"]);
// Números que não aparecem por acaso em id, data ou quantidade.
const PEDIDO = "913.37";
const COTACAO = "457.19";
const MARCAS = ["913.37", "457.19", "1826.74", "1371.57"];

/** Todo campo de dinheiro da compra, em qualquer nível. `pagination.total` é contagem, não dinheiro. */
function valores(corpo: unknown, caminho = ""): Array<{ readonly caminho: string; readonly valor: unknown }> {
  if (corpo === null || typeof corpo !== "object") return [];
  return Object.entries(corpo).flatMap(([chave, valor]) => {
    const aqui = `${caminho}.${chave}`;
    const deste = CHAVES_DE_VALOR.has(chave) && aqui !== ".pagination.total" ? [{ caminho: aqui, valor: valor as unknown }] : [];
    return [...deste, ...valores(valor, aqui)];
  });
}

if (!connectionString) {
  test("P-VOTOS-2512-2 custo de compra por alcance exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let admin: any;
  let org = "";
  let amplo: Pessoa;
  let restrito: Pessoa;
  let patioId = "";
  let fornecedorId = "";

  async function chamar(quem: Pessoa, metodo: string, caminho: string, corpo?: Json): Promise<Resposta> {
    const resposta = await fetch(`${h!.baseUrl}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...quem.headers, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: texto ? JSON.parse(texto) : {}, texto };
  }

  async function ok(quem: Pessoa, metodo: string, caminho: string, corpo?: Json): Promise<Resposta> {
    const resposta = await chamar(quem, metodo, caminho, corpo);
    assert.ok(resposta.status === 200 || resposta.status === 201, `${metodo} ${caminho}: ${resposta.status} ${resposta.texto}`);
    return resposta;
  }

  async function pessoa(nome: string, papel: string, alcance: Json): Promise<Pessoa> {
    const novo = await novoUsuario(h!, org, nome, papel);
    await admin.userAccessScope.create({ data: { tenant_id: org, user_id: novo.userId, created_by: novo.userId, updated_by: novo.userId, ...alcance } });
    const sessao = await entrar(h!, { tenantId: org, email: novo.email, password: novo.password });
    return { userId: novo.userId, headers: portador(sessao.accessToken) };
  }

  function semValor(resposta: Resposta, onde: string): void {
    const achados = valores(resposta.corpo);
    assert.ok(achados.length > 0, `${onde}: os campos de valor continuam na resposta`);
    for (const { caminho, valor } of achados) assert.equal(valor, null, `${onde}: ${caminho} é nulo, nunca zero`);
    for (const marca of MARCAS) assert.ok(!resposta.texto.includes(marca), `${onde}: o corpo não traz ${marca}`);
  }

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    admin = h.admin;
    const { PERMISSION_CATALOG } = await import("../src/modules/core-saas/permissions/catalog.js");
    const [postura] = (await h.client.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Json[];
    assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false });

    ({ tenantId: org } = await novaOrganizacao(h, "compra-custo"));
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    // O pedido de compra só é decidido pelo financeiro ou pelo administrador: a pessoa do pátio é do financeiro.
    for (const chaveDoPapel of ["manager", "finance"]) {
      const papel = await admin.role.create({ data: { tenant_id: org, key: chaveDoPapel, name: `Papel ${chaveDoPapel}`, scope: "tenant" } });
      for (const chave of PERMISSION_CATALOG) {
        const permissao = await ensurePermission(admin, chave);
        await admin.rolePermission.create({ data: { role_id: papel.id, permission_id: permissao.id } });
      }
    }
    const filial = await admin.branch.create({ data: { tenant_id: org, name: "Filial A", code: `F${randomUUID().slice(0, 6)}`, kind: "SETOR" } });
    patioId = (await admin.yard.create({ data: { tenant_id: org, branch_id: filial.id, name: "Pátio A", address: "Rua Um" } })).id;
    restrito = await pessoa("compra-patio-a", "finance", { scope_type: "YARD", yard_id: patioId });
    amplo = await pessoa("compra-empresa", "manager", { scope_type: "ORGANIZATION" });
    fornecedorId = (await ok(amplo, "POST", "/suppliers", {
      name: "Fornecedor sintético", document: "12345678901", phone: "1123456789", accessScopes: [{ type: "BRANCH", resourceId: filial.id }, { type: "YARD", resourceId: patioId }],
    })).corpo.data.id;
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  const primeiro = { description: "Pneu", quantity: "1" };
  const segundo = { description: "Pneu", quantity: "2" };
  const fluido = { description: "Fluido", quantity: "1", unit_value: "10.10" };

  for (const rota of ["/purchase-orders", "/purchase-quotes"]) {
    for (const { caso, items } of [
      { caso: "remover", items: [segundo] },
      { caso: "reordenar", items: [segundo, primeiro] },
      { caso: "inserir antes", items: [fluido, primeiro, segundo] },
    ]) {
      test(`N8/N9 ${rota}: ${caso} sem id recusa ambiguidade sem gravar no banco`, async () => {
        const criado = (await ok(amplo, "POST", rota, {
          supplier_id: fornecedorId, yard_id: patioId, title: "Rascunho",
          items: [{ ...primeiro, unit_value: PEDIDO }, { ...segundo, unit_value: COTACAO }],
        })).corpo.data;
        const resposta = await chamar(restrito, "PATCH", `${rota}/${criado.id}`, { title: "Não gravar", items });
        assert.equal(resposta.status, 409, resposta.texto);
        assert.ok(resposta.texto.includes("purchase_item_ambiguous"), resposta.texto);
        for (const marca of MARCAS) assert.ok(!resposta.texto.includes(marca), resposta.texto);
        const depois = (await ok(amplo, "GET", `${rota}/${criado.id}`)).corpo.data;
        assert.equal(depois.title, criado.title);
        assert.deepEqual(depois.items, criado.items);
      });
    }
  }
}
