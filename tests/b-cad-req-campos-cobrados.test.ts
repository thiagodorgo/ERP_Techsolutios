// B-CADASTROS-COMPLETOS F1 (R0) — o registro dos critérios DIZ A VERDADE sobre o que o servidor cobra.
//
// A medição deriva da ROTA: para cada campo de `exige`, um POST completo tem de entrar (controle) e o MESMO POST sem o
// campo tem de ser recusado — ou o campo está em `naoCobrados`. Vale nos dois sentidos: campo listado como não cobrado
// que o servidor passou a cobrar também reprova. O que não se mede por POST fica em NAO_MEDIDOS, por nome e motivo.
//
// Limite declarado: persistência em memória (rota, validação e serviço reais; sem as restrições do banco).
import { seedMemoryDailyPricing } from "./helpers/daily-pricing.js";
import assert from "node:assert/strict";
import { completeQuoteFields } from "./helpers/service-quote-complete.js";
import { recipientForStart } from "./helpers/f22-contract.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import { env } from "../src/config/env.js";

import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { seedEligibleProcess } from "./helpers/auction-eligible-memory.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

const REGISTRO = JSON.parse(readFileSync(new URL("../config/requisitos-de-criacao.json", import.meta.url), "utf8"));

/** `cadastro` (inteiro) ou `cadastro.campo` que a rota não permite medir aqui. Nunca se presume o resultado. */
const NAO_MEDIDOS: Record<string, string> = {
  jurisdiction_profile_yards: "vínculo criado dentro da transação do perfil, sem rota própria; medido no teste de convênio com banco",
  checklistTemplateComponent: "não há rota que crie o componente isolado; ele nasce dentro do POST do modelo de checklist",
  providerConnection: "a rota grava direto no Postgres, sem versão em memória; cada campo ausente é medido em tests/b-prov-f1-service.test.ts",
  platformPayoutShareRate: "a rota ainda não está montada; cada campo ausente é medido em tests/leg-m05-01-platform-share-input.test.ts",
  payoutYardTaxProfileDraft: "a rota de criação do rascunho fiscal grava direto no Postgres (createTaxProfileDraft só existe no repositório Prisma; em memória a rota devolve 503 tax_profile_unavailable); cada campo exigido é medido em tests/leg-m05-01-tax-profile.test.ts e -db",
  vehicleTrackingBinding: "não há POST na API; o vínculo é gravado por script de operação",
  yardTransfer: "não há rota que crie a troca isolada; ela nasce dentro da saída para outro pátio, medida em tests/b-troca-patio.test.ts",
};

type Corpo = Record<string, unknown>;
type Pedido = {
  readonly rota: string;
  readonly corpo: Corpo;
  readonly token?: string;
  readonly verificaIntacto?: () => Promise<void>;
};
/** `monta` devolve um pedido COMPLETO novo (dependências frescas); `campos` diz o que sai do corpo em cada campo. */
/** Sai do corpo (chaves; lista vazia = a rota não recebe o campo) ou, para o campo que vem no endereço, troca-se o id. */
type Retirada = readonly string[] | "no-endereco" | "repetir-controle" | "lot-number-gerado";
type Caso = {
  readonly monta: () => Promise<Pedido>;
  readonly campos: Record<string, Retirada>;
  readonly recusas?: Record<string, string>;
};

let server: Server;
let base = "";
let tokenOrg = "";
let tokenCompras = "";
let tokenFinanceiro = "";
let tokenPlataforma = "";
let fuelOperatorId = "";
let service: CoreSaasRegistry;
let tenantId = "";
let sequencia = 0;
let registraAlvo: (filialId: string) => void;
const n = () => `${++sequencia}`.padStart(4, "0");

before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.JWT_SECRET = "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  grantFleetScreensForRouteTests();
  const { createApp } = await import("../src/app.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const { CANONICAL_MODULE_KEYS } = await import("../src/modules/platform/platform-modules.service.js");
  const store = new InMemoryCoreSaasStore();
  service = new CoreSaasRegistry(store);
  server = createApp(new MemoryCoreSaasAdapter(service)).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const tenant = service.createTenant({ name: "Critérios medidos", modules: [...CANONICAL_MODULE_KEYS] });
  tenantId = tenant.id;
  fuelOperatorId = store.saveUser({
    id: randomUUID(), tenantId, name: "Operador de frota", email: "operador-frota@example.com",
    roles: ["operator"], branchIds: [], teams: [], status: "active", createdAt: new Date(),
  }).id;
  const email = `criterios-${Date.now()}@example.com`;
  const user = service.createUser({ tenantId, name: "Administração", email, roles: ["tenant_admin"] });
  tokenOrg = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: ["tenant_admin"] });
  // Alcance gravado da empresa inteira: sem ele a rota de prestador recusa escrever acessos.
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: user.id, actorUserId: user.id, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const { getMemorySupplierRepositoryForTests } = await import("../src/modules/suppliers/supplier.service.js");
  registraAlvo = (id) => getMemorySupplierRepositoryForTests().accessDirectory.registerTarget(tenantId, "BRANCH", id);
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, user.id, { type: "ORGANIZATION", resourceId: null });
  // Só a AUTORIZAÇÃO de grupo fiscal é dublada (em memória ela nega sempre); rota e validação são as reais.
  const { DenyFiscalGroupAuthorizer } = await import("../src/modules/fiscal/fiscal.service.js");
  DenyFiscalGroupAuthorizer.prototype.assertManager = async () => {};
  const tokenDaCompra = async (role: "manager" | "finance", name: string) => {
    const pessoa = service.createUser({
      tenantId, name, email: `compras-${role}-${Date.now()}@example.com`, roles: [role],
    });
    await getMemoryUserAccessScopeStoreForTests().replace({
      tenantId, userId: pessoa.id, actorUserId: user.id, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
    });
    return signAccessToken({ user_id: pessoa.id, tenant_id: tenantId, email: pessoa.email, roles: [role] });
  };
  tokenCompras = await tokenDaCompra("manager", "Gestor de compras");
  tokenFinanceiro = await tokenDaCompra("finance", "Financeiro");
  tokenPlataforma = await signAccessToken({ user_id: "usr_plataforma_criterios", tenant_id: "platform", email: "plataforma@example.com", roles: ["platform_admin"] });
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function post({ rota, corpo, token }: Pedido, method: "POST" | "PATCH" = "POST"): Promise<{ status: number; texto: string; data: any }> {
  const response = await fetch(`${base}${rota}`, {
    method,
    headers: { authorization: `Bearer ${token ?? tokenOrg}`, "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
  const texto = await response.text();
  let data: any;
  try {
    const corpoLido = JSON.parse(texto);
    data = corpoLido.data ?? corpoLido;
  } catch {
    data = undefined;
  }
  return { status: response.status, texto: texto.slice(0, 300), data };
}

/** Cria uma dependência e devolve o id. */
async function cria(rota: string, corpo: Corpo): Promise<string> {
  const r = await post({ rota, corpo });
  assert.ok(r.status < 300, `dependência ${rota}: ${r.status} ${r.texto}`);
  const id = r.data?.id ?? r.data?.item?.id;
  assert.ok(id, `dependência ${rota} sem id: ${r.texto}`);
  return id as string;
}

const pessoa = () => {
  const k = n();
  return service.createUser({ tenantId, name: `Pessoa ${k}`, email: `pessoa-${k}-${Date.now()}@example.com`, roles: ["operator"] }).id;
};
const filial = () =>
  cria("/branches", { name: `Filial ${n()}`, code: `F-${n()}`, cnpj: "11222333000181", postalCode: "01000000", street: "Rua Um", city: "Cidade", state: "SP" });
const corpoDoPatio = async (branch?: string) => ({
  name: `Pátio ${n()}`, address: "Rua Um, 1", branch_id: branch ?? (await filial()), yard_group_id: await cria("/yard-groups", { name: `Grupo ${n()}` }),
  financial_account_id: await conta(), city_ibge_code: "3550308", zip_code: "01001000", timezone: "America/Sao_Paulo",
});
const patio = async (branch?: string) => cria("/yards", await corpoDoPatio(branch));
const area = async () => cria(`/yards/${await patio()}/areas`, { name: `Área ${n()}`, code: `A${n()}`, kind: "BLOCK" });

const uuid = () => randomUUID();
/** CPF e CNPJ válidos e distintos: cliente, parte e prestador recusam documento repetido. */
const comDigitos = (base: string, pesos: readonly (readonly number[])[]) =>
  pesos.reduce((doc, p) => {
    const resto = p.reduce((soma, peso, i) => soma + peso * Number(doc[i]), 0) % 11;
    return `${doc}${resto < 2 ? 0 : 11 - resto}`;
  }, base);
const PESOS_CPF = [[10, 9, 8, 7, 6, 5, 4, 3, 2], [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]] as const;
const PESOS_CNPJ = [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]] as const;
const cpf = () => comDigitos(`52998${n()}`, PESOS_CPF);
const cnpj = () => comDigitos(`1122${n()}0001`, PESOS_CNPJ);
const veiculo = async () => cria("/vehicles", { plate: placa(), model: "Modelo", base_yard_id: await patio() });
const placa = () => `ABC${String.fromCharCode(65 + (sequencia % 26))}${n().slice(-3)}`.replace(/^(.{3})(.)(.)(.{2})$/, "$1$3$2$4");
const unidade = async () => cria("/authority-units", { kind: "ORGAO", name: `Unidade ${n()}`, default_yard_id: await patio() });
/** A rota de prestador só aceita acesso a uma filial que o diretório em memória conhece. */
const filialDoPrestador = async () => {
  const id = await filial();
  registraAlvo(id);
  return id;
};
const prestador = async () => cria("/suppliers", { name: `Prestador ${n()}`, document: cnpj(), phone: "11999990000", accessScopes: [{ type: "BRANCH", resourceId: await filialDoPrestador() }] });
const tabela = () => cria("/price-tables", { name: `Tabela ${n()}`, currency: "BRL", valid_from: "2027-01-01", valid_to: "2027-12-31", scope: "PRIVATE_CONTRACT" });
const servico = (isVehicleService = false) => cria("/service-catalog", { name: `Serviço ${n()}`, category: "towing", service_type: "tow", pricing_mode: "on_estimate", is_vehicle_service: isVehicleService });
const empresaParte = () => cria("/parties", { kind: "COMPANY", document_type: "CNPJ", display_name: `Empresa ${n()}`, document: cnpj(), contacts: [{ kind: "PHONE", source: "OPERATOR", phone: "11999990000" }] });
const conta = () => cria("/financial-accounts", { name: `Conta ${n()}`, kind: "cash" });

/** Chave vazia = a rota não tem como receber o campo: o corpo completo já vai sem ele. */
const CASOS: Record<string, Caso> = {
  impoundRelease: {
    monta: async () => {
      const processId = randomUUID(), now = new Date();
      getMemoryImpoundRepositoryForTests().seedProcessForTests({ id: processId, tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY", originAuthority: "Autoridade", enteredAt: now, custodySeqHead: 0, createdAt: now, updatedAt: now });
      const { getMemoryChargeRepositoryForTests } = await import("../src/modules/charging/charge.service.js");
      await getMemoryChargeRepositoryForTests().createManualCharge({ tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "1.00", totalAmount: "1.00", currency: "BRL", occurredAt: now });
      return { rota: `/impound-processes/${processId}/release/start`, corpo: { ...recipientForStart } };
    },
    campos: Object.fromEntries(Object.keys(recipientForStart).map((field) => [field, [field]])),
  },
  commissionPolicy: {
    monta: async () => ({
      rota: "/commissions/policies",
      corpo: { name: `Política ${n()}`, scope: "tenant", vertical: "field_services", effectiveFrom: "2026-01-01T00:00:00.000Z" },
    }),
    campos: { name: ["name"], scope: ["scope"], vertical: ["vertical"], effective_from: ["effectiveFrom"] },
  },
  payoutRecipient: {
    monta: async () => ({ rota: `/payouts/yards/${await patio()}/recipients`, corpo: { displayName: `Recebedor ${n()}`, effectiveFrom: "2026-01-01T00:00:00.000Z", paymentAccountRef: "conta-sintetica" } }),
    campos: { yard_id: "no-endereco", display_name: ["displayName"], effective_from: ["effectiveFrom"], payment_account_ref: ["paymentAccountRef"] },
  },
  payoutRule: {
    monta: async () => {
      const raiz = `/payouts/yards/${await patio()}`;
      const recipientId = await cria(`${raiz}/recipients`, { displayName: `Recebedor ${n()}`, effectiveFrom: "2026-01-01T00:00:00.000Z", paymentAccountRef: "conta-sintetica" });
      return { rota: `${raiz}/rules`, corpo: { scope: "YARD", recipientId, percentage: "10", reason: "Configuração", effectiveFrom: "2026-01-01T00:00:00.000Z" } };
    },
    campos: { yard_id: "no-endereco", recipient_id: ["recipientId"], scope: ["scope"], percentage: ["percentage"], reason: ["reason"], effective_from: ["effectiveFrom"] },
  },
  tenant: {
    monta: async () => {
      const rota = "/platform/tenants";
      const token = tokenPlataforma;
      const admin = { name: "Administração", email: `adm-${n()}@example.com` };
      const first = await post({
        rota, token, corpo: { name: `Organização ${n()}`, group: { name: `Grupo ${n()}` }, admin },
      });
      assert.equal(first.status, 201, first.texto);
      const groupId = first.data?.organization?.group?.id;
      assert.ok(groupId, "a primeira organização deve devolver o grupo criado");
      return {
        rota, token,
        corpo: { name: `Organização ${n()}`, group: { id: groupId }, admin: { ...admin, email: `adm-${n()}@example.com` } },
      };
    },
    // Em grupo existente, a rota também exige o primeiro administrador.
    campos: { admin_name: ["admin"], admin_email: ["admin"] },
  },
  branch: {
    monta: async () => ({ rota: "/branches", corpo: { name: `Filial ${n()}`, code: `FB-${n()}`, cnpj: cnpj(), street: "Rua Um", number: "1", district: "Centro", city: "Cidade", state: "SP", postalCode: "01000000" } }),
    campos: { company_document: ["cnpj"], address: ["street", "number", "district", "city", "state", "postalCode"] },
  },
  yard: {
    monta: async () => ({ rota: "/yards", corpo: await corpoDoPatio() }),
    campos: Object.fromEntries(["branch_id", "yard_group_id", "financial_account_id", "city_ibge_code", "zip_code", "timezone"].map((campo) => [campo, [campo]])),
  },
  yardGroup: {
    monta: async () => ({ rota: "/yard-groups", corpo: { name: `Grupo ${n()}` } }),
    campos: { name: ["name"] },
  },
  yardArea: {
    monta: async () => ({ rota: `/yards/${await patio()}/areas`, corpo: { name: `Área ${n()}`, code: `A${n()}`, kind: "BLOCK" } }),
    campos: { yard_id: "no-endereco", kind: ["kind"] },
  },
  yardSpot: {
    monta: async () => ({ rota: `/yard-areas/${await area()}/spots`, corpo: { code: `V${n()}`, vehicle_class: "CAR" } }),
    campos: { area_id: "no-endereco", vehicle_class: ["vehicle_class"] },
  },
  user: {
    monta: async () => ({ rota: "/users", corpo: { name: `Usuário ${n()}`, email: `u-${n()}@example.com`, cpf: cpf(), roles: ["operator"] } }),
    campos: { email: ["email"], roles: ["roles"], cpf: ["cpf"] },
  },
  operatorProfile: {
    monta: async () => ({ rota: "/operator-profiles", corpo: { user_id: uuid(), full_name: "Nome Completo", phone: "11999990000" } }),
    campos: { user_id: ["user_id"], full_name: ["full_name"], phone: ["phone"] },
  },
  team: {
    monta: async () => ({ rota: "/teams", corpo: { name: `Equipe ${n()}`, leader_user_id: uuid(), branch_id: await filial() } }),
    campos: { leader_user_id: ["leader_user_id"], branch_id: ["branch_id"] },
  },
  teamMember: {
    monta: async () => ({ rota: `/teams/${await cria("/teams", { name: `Equipe ${n()}`, leader_user_id: uuid(), branch_id: await filial() })}/members`, corpo: { user_id: uuid(), role_in_team: "member" } }),
    campos: { team_id: "no-endereco", user_id: ["user_id"], role_in_team: ["role_in_team"] },
  },
  towDriver: {
    monta: async () => ({ rota: "/tow-drivers", corpo: { full_name: `Guincheiro ${n()}`, supplier_id: await prestador(), yard_id: await patio() } }),
    campos: { name: ["full_name"], supplier_id: ["supplier_id"], yard_id: ["yard_id"] },
  },
  providerVehicle: {
    monta: async () => ({ rota: "/provider-vehicles", corpo: { plate: placa(), kind: "RAMPA", supplier_id: await prestador(), yard_id: await patio(), authorized_until: "2027-12-31" } }),
    campos: { supplier_id: ["supplier_id"], yard_id: ["yard_id"], authorized_until: ["authorized_until"] },
  },
  vehicle: {
    monta: async () => ({ rota: "/vehicles", corpo: { plate: placa(), model: "Modelo", base_yard_id: await patio() } }),
    campos: { plate: ["plate"], model: ["model"], base_yard_id: ["base_yard_id"] },
  },
  maintenanceOrder: {
    monta: async () => ({
      rota: "/maintenance-orders",
      corpo: {
        vehicle_id: await veiculo(),
        type: "corretiva",
        description: "Manutenção de teste",
        supplier: "Oficina de teste",
        budget_due_date: "2027-02-20",
      },
    }),
    campos: { workshop: ["supplier"], cost_or_budget_due_date: ["budget_due_date"] },
  },
  customer: {
    monta: async () => ({ rota: "/customers", corpo: { name: `Cliente ${n()}`, document: cpf(), phone: "11999990000", email: `c-${n()}@example.com` } }),
    campos: { document: ["document"], contact: ["phone", "email"] },
  },
  party: {
    monta: async () => ({ rota: "/parties", corpo: { kind: "PERSON", document_type: "CPF", display_name: `Parte ${n()}`, document: cpf(), contacts: [{ kind: "PHONE", source: "OPERATOR", phone: "11999990000" }] } }),
    // sem documento, o tipo sai junto: a parte pode nascer com "sem documento".
    campos: { document: ["document", "document_type"], contact: ["contacts"] },
  },
  partyBankAccount: {
    monta: async () => ({ rota: `/parties/${await empresaParte()}/bank-accounts`, corpo: { bank_code: "001", agency: "1234", agency_digit: "5", account: "98765", account_digit: "4", account_type: "CHECKING" } }),
    campos: { party_id: "no-endereco" },
  },
  supplier: {
    monta: async () => ({ rota: "/suppliers", corpo: { name: `Prestador ${n()}`, document: cnpj(), phone: "11999990000", accessScopes: [{ type: "BRANCH", resourceId: await filialDoPrestador() }] } }),
    campos: { document: ["document"], contact: ["phone"], access_scopes: ["accessScopes"] },
  },
  authorityUnit: {
    monta: async () => ({ rota: "/authority-units", corpo: { kind: "ORGAO", name: `Unidade ${n()}`, default_yard_id: await patio() } }),
    campos: { kind: ["kind"], name: ["name"], default_yard_id: ["default_yard_id"] },
  },
  authorityCredential: {
    monta: async () => ({ rota: "/authority-credentials", corpo: { authority_name: `Autoridade ${n()}`, authority_unit_name: `Unidade ${n()}`, yard_id: await patio(), agent_phone: "11988887777", agent_email: `aut-${n()}@example.com`, username: `autoridade-${n()}` } }),
    campos: { authority_name: ["authority_name"], authority_unit_name: ["authority_unit_name"], yard_id: ["yard_id"], agent_phone: ["agent_phone"], agent_email: ["agent_email"] },
  },
  officialAuctioneer: {
    monta: async () => ({ rota: "/letter-cadastros/auctioneers", corpo: { name: `Leiloeiro ${n()}`, branch_id: await filial(), registration_number: "R-1" } }),
    campos: { branch_id: ["branch_id"], registration_number: ["registration_number"] },
  },
  officialSignatory: {
    monta: async () => ({ rota: "/letter-cadastros/signatories", corpo: { branch_id: await filial(), authority_unit_id: await unidade(), signatory_role: "AUTHORITY", full_name: "Nome", position: "Cargo", valid_from: "2027-01-01", valid_until: "2027-12-31" } }),
    campos: { authority_unit_id: ["authority_unit_id"] },
  },
  expensePolicy: {
    monta: async () => ({ rota: "/expense-policies", corpo: { name: "Política", limits: { fuel: 100 } } }),
    campos: { name: ["name"], policy_terms: ["limits"] },
  },
  expenseReport: {
    monta: async () => ({ rota: "/expense-reports", corpo: { period_start: "2026-06-01", period_end: "2026-06-30", origin: "campo", cost_center: "Operação" } }),
    campos: { period_start: ["period_start"], period_end: ["period_end"], origin: ["origin"], cost_center: ["cost_center"] },
  },
  scheduledNotification: {
    monta: async () => ({ rota: "/notifications/scheduled", corpo: { title: "Prazo", message: "Verificar", notify_at: "2999-01-01T09:00", visibility: "private" } }),
    campos: { title: ["title"], message: ["message"], notify_at: ["notify_at"], visibility: ["visibility"] },
  },
  officialAuthoritySeal: {
    monta: async () => ({ rota: "/letter-cadastros/authority-seals", corpo: { branch_id: await filial(), authority_unit_id: await unidade(), role_title: "Autoridade", authorized_from: "2027-01-01" } }),
    campos: { branch_id: ["branch_id"], authority_unit_id: ["authority_unit_id"], role_title: ["role_title"], authorized_from: ["authorized_from"] },
  },
  vehicleType: {
    monta: async () => ({ rota: "/vehicle-types", corpo: { name: `Tipo ${n()}`, category: "CAR" } }),
    campos: { name: ["name"], category: ["category"] },
  },
  serviceCatalog: {
    monta: async () => ({ rota: "/service-catalog", corpo: { name: `Serviço ${n()}`, category: "towing", service_type: "tow", pricing_mode: "on_estimate", is_vehicle_service: false } }),
    campos: { category: ["category"], type: ["service_type"], pricing_mode: ["pricing_mode"], is_vehicle_service: ["is_vehicle_service"] },
  },
  priceTable: {
    monta: async () => ({ rota: "/price-tables", corpo: { name: `Tabela ${n()}`, currency: "BRL", valid_from: "2027-01-01", valid_to: "2027-12-31", scope: "PRIVATE_CONTRACT" } }),
    campos: { validity: ["valid_from", "valid_to"], scope: ["scope"] },
  },
  yardPriceSheet: {
    monta: async () => ({ rota: "/price-tables/yard-sheets", corpo: { yardId: await patio(), priceTableId: await tabela(), name: `Folha ${n()}`, vehicleCategory: "CAR" } }),
    campos: { price_table_id: ["priceTableId"] },
  },
  yardPriceSheetItem: {
    monta: async () => ({ rota: `/price-tables/yard-sheets/${await cria("/price-tables/yard-sheets", { yardId: await patio(), priceTableId: await tabela(), name: `Folha ${n()}`, vehicleCategory: "CAR" })}/items`, corpo: { serviceCatalogId: await servico(), unitPrice: 10, pricingMode: "VALUE", value: 10, name: "Item" } }),
    campos: { sheet_id: "no-endereco" },
  },
  tariff: {
    monta: async () => ({ rota: "/tariffs", corpo: { priceTableId: await tabela(), serviceCatalogId: await servico(), unitPrice: 10, currency: "BRL", origin: "manual", name: `Tarifa ${n()}`, billingMode: "UNIT", validFrom: "2027-01-01", validTo: "2027-12-31" } }),
    campos: { price_table_id: ["priceTableId"], billing_mode: ["billingMode"], valid_from: ["validFrom"], service_scope: ["serviceCatalogId"] },
  },
  tag: { monta: async () => ({ rota: "/tags", corpo: { name: `Marca ${n()}` } }), campos: { name: ["name"] } },
  faqItem: {
    monta: async () => ({ rota: "/faq", corpo: { topic: `Assunto ${n()}`, subject: `Título ${n()}`, answer: "Resposta" } }),
    campos: { topic: ["topic"], subject: ["subject"], answer: ["answer"] },
  },
  poi: { monta: async () => ({ rota: "/pois", corpo: { name: `Ponto ${n()}`, latitude: -23.5, longitude: -46.6 } }), campos: { name: ["name"] } },
  holidayDate: { monta: async () => ({ rota: "/holidays", corpo: { name: `Feriado ${n()}`, month: 1 + (sequencia % 12), day: 1 + (sequencia % 27) } }), campos: { name: ["name"], month: ["month"], day: ["day"] } },
  documentType: { monta: async () => ({ rota: "/document-types", corpo: { name: `Documento ${n()}`, paymentMethod: "pix", shortName: String.fromCharCode(65 + (sequencia % 26), 65 + (Math.floor(sequencia / 26) % 26)) } }), campos: { name: ["name"] } },
  financialAccount: {
    monta: async () => ({ rota: "/financial-accounts", corpo: { name: `Banco ${n()}`, kind: "bank", bankName: "001", agency: "1234", accountNumber: `${n()}` } }),
    campos: { bank: ["bankName"], agency: ["agency"], number: ["accountNumber"] },
  },
  financialInstitution: { monta: async () => ({ rota: "/financial-institutions", corpo: { name: `Instituição ${n()}` } }), campos: { name: ["name"] } },
  costCenter: { monta: async () => ({ rota: "/cost-centers", corpo: { name: `Centro ${n()}` } }), campos: { name: ["name"] } },
  financialCategory: { monta: async () => ({ rota: "/financial-categories", corpo: { name: `Categoria ${n()}`, kind: "ORIGEM" } }), campos: { name: ["name"] } },
  jurisdictionProfile: {
    monta: async () => {
      const daily = await seedMemoryDailyPricing(tenantId, "Diária A do cadastro");
      await seedMemoryDailyPricing(tenantId, "Diária B do cadastro");
      return { rota: "/jurisdiction-profiles", corpo: {
        scope: "PRIVATE_CONTRACT", name: `Perfil ${n()}`, appliesToAllYards: true, daily_service_catalog_id: daily,
      } };
    },
    campos: { aplicacao: ["appliesToAllYards"], daily_service_catalog_id: ["daily_service_catalog_id"] },
  },
  serviceQuote: {
    monta: async () => ({
      rota: "/service-quotes",
      corpo: { ...completeQuoteFields(await patio()), service_catalog_id: await servico(true), price_source: "manual", unit_price: 50 },
    }),
    campos: {
      vehicle_plate: ["vehicle_plate"], vehicle_model: ["vehicle_model"], vehicle_color: ["vehicle_color"],
      owner_name: ["owner_name"], yard_id: ["yard_id"], origin: ["service_address"], destination: ["destination_address"],
    },
  },
  insurancePolicy: {
    monta: async () => ({ rota: "/insurance-policies", corpo: { seguradora: "Seguradora", valor: 10, numero_apolice: `P-${n()}`, cobertura: "Total", vigencia_inicio: "2027-01-01", vigencia_fim: "2027-12-31", vehicle_id: await veiculo() } }),
    campos: { coverage: ["cobertura"] },
  },
  tenantFiscalSetting: {
    monta: async () => ({ rota: "/fiscal/issuer-settings", corpo: { scopeType: "TENANT", issuerDocument: cnpj(), issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://teste", effectiveFrom: "2027-01-01" } }),
    campos: { scope: ["scopeType"], validity: ["effectiveFrom"], credential_secret_ref: ["credentialSecretRef"] },
  },
  externalConsultationCredential: {
    monta: async () => ({ rota: "/external-consultation-credentials", corpo: { partnerName: `Parceiro ${n()}`, partnerCnpj: cnpj() } }),
    campos: { partnerName: ["partnerName"], partnerCnpj: ["partnerCnpj"] },
  },
  fiscalServiceClassification: {
    monta: async () => ({ rota: "/fiscal/service-classifications", corpo: { serviceCode: `S${n()}`, description: `Classificação ${n()}`, allBranches: true, effectiveFrom: "2027-01-01" } }),
    campos: { service_code: ["serviceCode"], description: ["description"], scope: ["allBranches"], validity: ["effectiveFrom"] },
  },
  fiscalTaxRule: {
    monta: async () => ({ rota: "/fiscal/tax-rules", corpo: { scopeType: "GROUP", economicGroupId: uuid(), taxLevel: "MUNICIPAL", taxCode: `T${n()}`, ratePercent: "5", regime: "normal", source: "Lei", effectiveFrom: "2027-01-01", effectiveTo: "2027-12-31" } }),
    campos: { scope: ["scopeType"], tax_code: ["taxCode"], rate_percent: ["ratePercent"], regime: ["regime"], source: ["source"], validity: ["effectiveFrom"] },
  },
  cheque: {
    monta: async () => ({ rota: "/cheques", corpo: { accountId: await conta(), direction: "received", chequeNumber: n(), amount: 10, bank: "001", due_date: "2027-01-10" } }),
    campos: { "is_sight ou due_date": ["due_date"], "cheque_number único por conta": "repetir-controle" },
  },
  financialTitle: {
    monta: async () => ({ rota: "/financial-titles", corpo: { direction: "receivable", partyType: "other", partyName: "Contraparte", description: `Título ${n()}`, amount: 10, dueDate: "2027-01-10", accountId: await conta(), categoryId: await cria("/financial-categories", { name: `Categoria ${n()}`, kind: "ORIGEM" }), costCenterId: await cria("/cost-centers", { name: `Centro ${n()}` }) } }),
    campos: { account_id: ["accountId"], category: ["categoryId"], cost_center: ["costCenterId"] },
  },
  fine: {
    monta: async () => ({ rota: "/fines", corpo: { numeroAuto: `AUTO-${n()}`, vehicleId: await veiculo(), dataInfracao: "2026-01-10T10:00:00.000Z", amount: 10, description: "Multa", orgao: "Órgão", valor: 10, driverId: pessoa() } }),
    campos: { driver_or_responsible: ["driverId"] },
  },
  damage: {
    monta: async () => ({ rota: "/damages", corpo: { vehicleId: await veiculo(), data: "2026-01-10", gravidade: "leve", descricao: "Avaria", occurredAt: "2026-01-10T10:00:00.000Z", description: "Avaria", responsibleOperatorProfileId: await cria("/operator-profiles", { user_id: uuid(), full_name: "Pessoa Operadora", phone: "11999990000" }), workOrderId: await cria("/work-orders", { service_details: { is_vehicle: false }, title: `OS ${n()}`, yard_id: await patio() }) } }),
    campos: { responsible: ["responsibleOperatorProfileId"], work_order_id: ["workOrderId"] },
  },
  fuelLog: {
    monta: async () => ({ rota: "/fuel-logs", corpo: { vehicleId: await veiculo(), fueledAt: "2026-01-10T10:00:00.000Z", liters: 10, totalValue: 50, odometer: 1000, operator_id: fuelOperatorId, yardId: await patio() } }),
    campos: { operator: ["operator_id"], yard_id: ["yardId"] },
  },
  fleetCard: {
    monta: async () => ({ rota: "/fleet-cards", corpo: { label: `Cartão ${n()}`, operator_name: "Operadora", closing_day: 10, due_day: 20 } }),
    campos: { card_label: ["label"], operator_name: ["operator_name"], closing_day: ["closing_day"], due_day: ["due_day"] },
  },
  purchaseOrder: {
    monta: async () => ({ rota: "/purchase-orders", corpo: { title: `Compra ${n()}`, supplierId: await prestador(), items: [{ description: "Item", quantity: "1", unitValue: "10.00" }], yardId: await patio() } }),
    campos: { yard_id: ["yardId"] },
  },
  purchaseOrderReceipt: {
    monta: async () => {
      const inventoryItemId = await cria("/inventory-items", {
        sku: `REC-${n()}`, name: "Item de recebimento", unit: "un", purchasePrice: 10, salePrice: 12,
      });
      const pedido = await post({
        rota: "/purchase-orders",
        corpo: {
          title: `Compra para recebimento ${n()}`, supplierId: await prestador(), yardId: await patio(),
          items: [{ inventoryItemId, description: "Item", quantity: "1", unitValue: "10.00" }],
        },
      });
      assert.equal(pedido.status, 201, pedido.texto);
      const rota = `/purchase-orders/${pedido.data.id}`;
      const enviado = await post({ rota, corpo: { status: "submitted" }, token: tokenCompras }, "PATCH");
      assert.equal(enviado.status, 200, enviado.texto);
      const aprovado = await post({ rota: `${rota}/approve`, corpo: {}, token: tokenFinanceiro });
      assert.deepEqual([aprovado.status, aprovado.data?.status], [200, "approved"], aprovado.texto);
      return {
        rota: `${rota}/receive`,
        token: tokenCompras,
        verificaIntacto: async () => {
          const consulta = await fetch(`${base}${rota}`, { headers: { authorization: `Bearer ${tokenCompras}` } });
          assert.equal(consulta.status, 200);
          const { data } = await consulta.json();
          assert.equal(data.status, "approved", "a recusa preserva o pedido aprovado");
        },
        corpo: {
          client_action_id: uuid(), nf_number: `NF-${n()}`, received_at: "2026-12-28", due_date: "2027-01-31",
          items: [{ order_item_id: pedido.data.items[0].id, quantity: "1" }],
        },
      };
    },
    campos: {
      client_action_id: ["client_action_id"], nf_number: ["nf_number"], received_at: ["received_at"],
      due_date: ["due_date"], items: ["items"],
    },
    recusas: {
      client_action_id: "invalid_uuid", nf_number: "required_field", received_at: "invalid_date",
      due_date: "invalid_date", items: "items_required",
    },
  },
  inventoryItem: {
    monta: async () => ({ rota: "/inventory-items", corpo: { sku: `SKU-${n()}`, name: `Item ${n()}`, unit: "un", purchasePrice: 10, salePrice: 12 } }),
    campos: { price: ["purchasePrice", "salePrice"] },
  },
  auctionRoundEdict: {
    monta: async () => {
      const repo = getMemoryImpoundRepositoryForTests();
      const process = await repo.openFromRemovalAtomic({ tenantId, serviceOrderId: uuid(), profileId: uuid(), originAuthority: "Autoridade", unidentifiedReason: "Sem placa", completedAt: new Date(), actorId: undefined });
      await repo.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "ACTIVE_CUSTODY", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined } });
      return { rota: `/impound-processes/${process.id}/auction/edicts`, corpo: { round_number: 1, edict_reference: "EDITAL-1", classification: "CONSERVED", published_at: "2026-01-01", business_days: 15 } };
    },
    campos: { classification: ["classification"], published_at: ["published_at"], business_days: ["business_days"] },
  },
  auctionEdict: {
    monta: async () => ({ rota: "/auction-events", corpo: { client_action_id: uuid(), name: `Leilão ${n()}`, auction_on: "2027-02-01", branch_id: await filial(), edict_on: "2027-01-10" } }),
    campos: { branch_id: ["branch_id"], edict_date: ["edict_on"] },
  },
  auctionLot: {
    monta: async () => {
      const branchId = await filial();
      const evento = await cria("/auction-events", {
        client_action_id: uuid(), name: `Leilão ${n()}`, auction_on: "2099-06-30", branch_id: branchId, edict_on: "2099-06-01",
      });
      const processId = await seedEligibleProcess(tenantId, branchId);
      return { rota: `/auction-events/${evento}/lots`, corpo: { process_id: processId, classification: "CONSERVED" } };
    },
    // O número do lote não é recebido pela rota.
    campos: { event_id: "no-endereco", number: "lot-number-gerado", classification: ["classification"] },
  },
  impoundProcess: {
    monta: async () => ({
      rota: "/impound-processes",
      corpo: {
        profile_id: uuid(), origin_authority: "Autoridade", owner_name: "Proprietário", vehicle_plate: placa(), vehicle_brand: "Fabricante", vehicle_model: "Modelo", vehicle_color: "Cor",
        removal_document_number: `REM-${n()}`, yard_id: await patio(), vehicle_type_id: await cria("/vehicle-types", { name: `Tipo ${n()}`, category: "CAR" }),
      },
    }),
    campos: { vehicle_type_id: ["vehicle_type_id"] },
  },
  checklistApplicabilityRule: {
    monta: async () => {
      const modelo = await post({ rota: "/tenant/checklists", corpo: { name: `Checklist ${n()}`, type: "custom", components: [{ type: "vehicle_selector", label: "Campo" }] } });
      const publicado = await post({ rota: `/tenant/checklists/${modelo.data.id}/publish`, corpo: { expectedUpdatedAt: modelo.data.updatedAt, applicability: regraSemEfeito() } });
      assert.equal(publicado.status, 200, publicado.texto);
      return { rota: "/tenant/checklists/applicability", corpo: { templateId: modelo.data.id, role: "custody_yard", vehicleInspectionType: "CAR", yardId: await patio() } };
    },
    campos: { template_id: ["templateId"], applicability_role: ["role"], vehicle_inspection_type: ["vehicleInspectionType"] },
  },
  checklistTemplate: { monta: async () => ({ rota: "/tenant/checklists", corpo: { name: `Checklist ${n()}`, type: "custom", components: [{ type: "vehicle_selector", label: "Campo" }] } }), campos: { name: ["name"] } },
  thirdPartyVehicleIdentity: {
    monta: async () => ({ rota: "/vehicle-identities", corpo: { plate: placa(), chassis: `9BWZZZ377VT00${n()}`, unidentified: false } }),
    campos: { plate: ["plate"] },
  },
};

test("registro × rota: todo cadastro e todo campo exigido foi medido ou está em NAO_MEDIDOS", () => {
  const semMedida: string[] = [];
  for (const [cadastro, entrada] of Object.entries(REGISTRO.cadastros) as [string, any][]) {
    for (const campo of entrada.exige) {
      const medido = CASOS[cadastro]?.campos[campo] !== undefined;
      const declarado = NAO_MEDIDOS[cadastro] !== undefined || NAO_MEDIDOS[`${cadastro}.${campo}`] !== undefined;
      if (medido === declarado) semMedida.push(`${cadastro}.${campo} (${medido ? "medido E declarado" : "nem medido nem declarado"})`);
    }
  }
  assert.deepEqual(semMedida, []);
});

for (const [cadastro, caso] of Object.entries(CASOS)) {
  test(`registro × rota: ${cadastro}`, async (t) => {
    if (cadastro === "auctionRoundEdict") {
      const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
      t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
      env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
    }
    const entrada = REGISTRO.cadastros[cadastro];
    assert.ok(entrada, `${cadastro} não está no registro`);
    const naoCobrados = new Set<string>(entrada.naoCobrados ?? []);
    const divergencias: string[] = [];
    const completo = await caso.monta();
    const controle = await post(completo);
    assert.ok(controle.status < 300, `controle: o POST completo ${completo.rota} tem de entrar: ${controle.status} ${controle.texto}`);
    for (const campo of entrada.exige as string[]) {
      const chaves = caso.campos[campo];
      if (!chaves) continue;
      if (chaves === "lot-number-gerado") {
        assert.match(controle.data?.lot_number, /^\d{3,}$/, controle.texto);
        continue;
      }
      const pedido = await caso.monta();
      const corpo = { ...pedido.corpo };
      let rota = pedido.rota;
      if (chaves === "repetir-controle") {
        const repetido = await post(completo);
        assert.deepEqual([repetido.status, repetido.data?.error?.reason], [409, "cheque_number_exists"], repetido.texto);
        continue;
      }
      if (chaves === "no-endereco") {
        rota = rota.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}\//, `/${randomUUID()}/`);
        assert.notEqual(rota, pedido.rota, `${cadastro}.${campo}: não há id no endereço`);
      }
      for (const chave of chaves === "no-endereco" ? [] : chaves) {
        assert.ok(chave in pedido.corpo, `${cadastro}.${campo}: o corpo completo não leva ${chave}`);
        delete corpo[chave];
      }
      const r = await post({ ...pedido, rota, corpo });
      const motivo = caso.recusas?.[campo];
      if (motivo !== undefined) {
        assert.deepEqual([r.status, r.data?.error?.field, r.data?.error?.reason], [400, campo, motivo], r.texto);
        await pedido.verificaIntacto?.();
        // O mesmo pedido ainda aceita receber o saldo inteiro com a mesma ação, sem replay.
        const corrigido = await post(pedido);
        assert.deepEqual(
          [corrigido.status, corrigido.data?.replayed, corrigido.data?.items?.[0]?.quantity],
          [201, false, "1.000"], corrigido.texto,
        );
        t.diagnostic(`${campo}: ${r.status} ${motivo}; corpo completo: ${corrigido.status}, replay=${corrigido.data.replayed}`);
      }
      assert.ok(r.status < 500 && r.status !== 401 && r.status !== 403, `${cadastro} sem ${campo}: resposta que não mede nada: ${r.status} ${r.texto}`);
      const aceito = r.status < 300;
      if (aceito && !naoCobrados.has(campo)) divergencias.push(`${campo}: o servidor aceita sem (${r.status}) e não está em naoCobrados`);
      if (process.env.CRITERIOS_DEBUG) console.log(`RECUSA? ${cadastro}.${campo} ${r.status} ${r.texto.slice(0, 200)}`);
      if (!aceito && naoCobrados.has(campo)) divergencias.push(`${campo}: está em naoCobrados mas o servidor recusa (${r.status} ${r.texto})`);
    }
    assert.deepEqual(divergencias, [], `${cadastro}: ${divergencias.join(" | ")}`);
  });
}
