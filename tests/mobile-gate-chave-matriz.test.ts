import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { abrirArnesDoGate, TODOS_OS_MODULOS, type ArnesDoGate, type Resposta } from "./helpers/san3-18-gate.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

// B-MOBILE-GATE-CHAVE (item 66 do portão) — T2: a régua de cada gate do app é medida NO SERVIDOR, papel a papel.
//
// O que este arquivo enuncia (plano v1 §4.2; Emenda 1 R1.3–R1.5 e R2.1; abertura RA1.4 e RA1.5; revisão REV66-01/-05):
//   - o app real (`createApp`) sobre o núcleo em memória, com JWT de verdade (o arnês do B-SAN3-18). Cabeçalho
//     `x-role` NÃO serve: o gate de módulo só decide quando há ator do JWT (`module-gate.middleware.ts`, "sem
//     `request.actor`: segue"), e sem ele os casos de módulo da R2.1 não teriam como dar 403 `module_not_enabled`;
//   - para cada um dos 9 papéis canônicos: o bootstrap (`permissions` e `modules`) e o veredito de cada rota que a
//     tela usa — G1 `GET /mobile/checklists/available`, G4 `POST /approvals/:id/approve` e G1b um
//     `checklist.item_answer` no `POST /mobile/sync/checklist-actions`. G2 e G3 (as telas de estoque fabricado)
//     saíram do app no B-O6R-04b, com a rota de disponibilidade e os tipos `inventory.*` do servidor;
//   - G1 e G4: libera = status ≠ 403; todo 403 traz `reason` ∈ {permission_required, module_not_enabled}, e
//     qualquer outro 403 FALHA (R1.5);
//   - G1b: decidido pelo RESULTADO DA AÇÃO, nunca só pelo status (R1.3, RA1.4). Libera ⇔ 200 e a ação em
//     `accepted`/`already_applied`; bloqueia ⇔ 403 com o motivo acima OU 200 com a ação em `rejected` e
//     o motivo exato da ação. O gestor chega pela chave de exceção de coleta, mas o item genérico exige
//     checklist_runs:update. Qualquer outro desfecho FALHA na hora e a fixture não é gravada;
//   - os 5 casos de módulo (R2.1): G1 e G1b numa organização sem o módulo; G4 com só `approvals`, só
//     `work_orders` e nenhum dos dois;
//   - a matriz é comparada com `mobile/flutter_app/test/fixtures/mobile_gate_matrix.json`, que é GERADA aqui
//     (`UPDATE_MOBILE_GATE_FIXTURE=1`) e nunca escrita à mão. O app lê a mesma fixture (T1 e T3);
//   - os casos explícitos (R1.4, RA1.5) leem a MESMA matriz que vai para a fixture e nunca recalculam a decisão
//     (REV66-01), para que trocar a decisão por `status !== 403` (M15) fique vermelho.
// O teste nunca confere o texto `message` de erro, só `status` e `reason` (abertura §2, A1).

const ESTE_ARQUIVO = fileURLToPath(import.meta.url);
const FIXTURE = path.resolve(path.dirname(ESTE_ARQUIVO), "../mobile/flutter_app/test/fixtures/mobile_gate_matrix.json");

const PAPEIS = [
  "platform_admin",
  "tenant_admin",
  "manager",
  "operator",
  "finance",
  "inventory",
  "field_technician",
  "auditor",
  "support",
] as const;
type Papel = (typeof PAPEIS)[number];
type Gate = "G1" | "G1b" | "G4" | "G6" | "G7" | "G9";
const GATES: readonly Gate[] = ["G1", "G1b", "G4", "G6", "G7", "G9"];
const MOTIVOS_DE_BLOQUEIO = new Set(["permission_required", "module_not_enabled"]);

type Bootstrap = {
  readonly tenant: { readonly id: string; readonly name: string };
  readonly user: { readonly id: string; readonly email: string };
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly modules: readonly { readonly key: string; readonly enabled: boolean }[];
  readonly feature_flags: Record<string, unknown>;
};

type Bruto = { readonly status: number; readonly reason: string; readonly balde: string; readonly motivoDaAcao: string };

type Matriz = {
  readonly _gerado_por: string;
  readonly papeis: Record<string, { readonly bootstrap: Bootstrap; readonly libera: Record<Gate, boolean> }>;
  readonly modulos: Record<string, { readonly gate: Gate; readonly papel: Papel; readonly bootstrap: Bootstrap; readonly libera: boolean }>;
};

type Medicao = {
  readonly matriz: Matriz;
  readonly brutos: Record<string, Record<Gate, Bruto>>;
};

let gate: ArnesDoGate;
let medicao: Promise<Medicao> | undefined;

before(async () => {
  gate = await abrirArnesDoGate();
});

after(async () => {
  await gate.fechar();
});

function medir(): Promise<Medicao> {
  medicao ??= medirTudo();
  return medicao;
}

async function atorCom(modules: readonly string[], papel: string) {
  const org = gate.criarOrganizacao(modules);
  // O papel que decide é o do JWT (no núcleo em memória não há resolvedor persistente de RBAC). O cadastro do
  // usuário não aceita papel de plataforma pelos fluxos de organização (B-O6R-01), então o `platform_admin` nasce
  // com um papel atribuível no cadastro e leva `platform_admin` no token, que é o que a rota lê.
  const user = gate.criarUsuario(org.id, [papel === "platform_admin" ? "viewer" : papel]);
  const token = await gate.token({ tenantId: org.id, userId: user.id, email: user.email, roles: [papel] });
  return { org, user, token };
}

// O bootstrap vai para a fixture só com o que o app lê nos gates e no parse (`bootstrapSessionFromJson`):
// `roles`, `permissions` (ordenadas), `modules` (ordenados) e `feature_flags`. Identificador e e-mail, que mudam a
// cada execução, viram marcadores fixos; nenhuma permissão e nenhum módulo são escritos aqui.
function normalizarBootstrap(rotulo: string, r: Resposta): Bootstrap {
  assert.equal(r.status, 200, `bootstrap ${rotulo}: ${JSON.stringify(r.body)}`);
  const data = r.body.data;
  return {
    tenant: { id: `org-${rotulo}`, name: `Organização ${rotulo}` },
    user: { id: `user-${rotulo}`, email: `${rotulo}@exemplo.test` },
    roles: [...data.roles],
    permissions: [...data.permissions].sort(),
    modules: [...data.modules]
      .map((m: { key: string; enabled: boolean }) => ({ key: m.key, enabled: m.enabled }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    feature_flags: data.feature_flags,
  };
}

function bruto(r: Resposta, balde = "", motivoDaAcao = ""): Bruto {
  return { status: r.status, reason: r.reason, balde, motivoDaAcao };
}

// G1 e G4 (R1.5): libera = status ≠ 403; um 403 fora dos dois motivos derruba a medição inteira.
function decidirPorStatus(rotulo: string, r: Resposta): boolean {
  if (r.status !== 403) return true;
  if (!MOTIVOS_DE_BLOQUEIO.has(r.reason)) {
    throw new Error(`${rotulo}: 403 com motivo inesperado "${r.reason}" (${JSON.stringify(r.body)})`);
  }
  return false;
}

// G1b (R1.3, RA1.4): pelo resultado da ação. Todo desfecho fora dos três previstos derruba a medição.
function decidirPorAcao(
  rotulo: string,
  r: Resposta,
  clientActionId: string,
  motivoEsperado = "permission_required",
): { libera: boolean; bruto: Bruto } {
  if (r.status === 403) {
    if (!MOTIVOS_DE_BLOQUEIO.has(r.reason)) {
      throw new Error(`${rotulo}: 403 com motivo inesperado "${r.reason}" (${JSON.stringify(r.body)})`);
    }
    return { libera: false, bruto: bruto(r) };
  }
  if (r.status !== 200) {
    throw new Error(`${rotulo}: desfecho inesperado HTTP ${r.status} (${JSON.stringify(r.body)})`);
  }
  const data = r.body?.data ?? {};
  for (const balde of ["accepted", "already_applied", "rejected", "conflicts"] as const) {
    const achada = (data[balde] ?? []).find((item: { client_action_id?: string }) => item.client_action_id === clientActionId);
    if (!achada) continue;
    const motivo = String(achada.error?.reason ?? "");
    if (balde === "accepted" || balde === "already_applied") return { libera: true, bruto: bruto(r, balde, motivo) };
    if (balde === "rejected" && motivo === motivoEsperado) return { libera: false, bruto: bruto(r, balde, motivo) };
    throw new Error(`${rotulo}: ação em "${balde}" com motivo "${motivo}" (${JSON.stringify(achada)})`);
  }
  throw new Error(`${rotulo}: a ação ${clientActionId} não voltou em balde nenhum (${JSON.stringify(r.body)})`);
}

async function chamarG1(token: string) {
  return gate.chamar("GET", "/api/v1/mobile/checklists/available", { token });
}

async function chamarG4(token: string) {
  return gate.chamar("POST", `/api/v1/approvals/${randomUUID()}/approve`, { token, body: {} });
}

// R1.3: run NOVA por papel, criada pelo administrador da organização (o técnico não cria run, D-CHK-DISPATCH-CREATE).
// "Payload válido" para quem só mexe no que é seu (`actorMutatesAssignedOnly`, B-O6R-07c-b1) exige que a run seja de
// uma OS ATRIBUÍDA ao ator. Medido no F0: a run solta do molde (`relatedEntityId: "local-work-order-1"`) volta
// `rejected` com `not_assigned_to_actor` para o técnico de campo, e a regra fail-closed derrubou a medição. Por isso a
// run nasce pelo caminho real do app (o mesmo do `tests/o6r07c-b-scope.test.ts`): o administrador cria a OS com o
// modelo de checklist e a DESPACHA ao usuário do papel; o despacho provisiona a vistoria. A regra de decisão (R1.3) e
// os casos explícitos (R1.4) não mudam. O despacho só aceita técnico de campo como alvo
// (`target_not_field_technician`): para o técnico, o alvo é o próprio usuário do papel; para os demais papéis, que
// mexem em toda a organização (`WORK_ORDER_MUTATION_SCOPE`), a OS vai a um técnico da mesma organização.
async function novaRun(tokenAdmin: string, alvoDoDespacho: string) {
  const criado = await gate.chamar("POST", "/api/v1/tenant/checklists", {
    token: tokenAdmin,
    body: {
      name: "Checklist do gate (B-MOBILE-GATE-CHAVE)",
      type: "technical_evidence",
      schema: { source: "mobile_gate_chave" },
      components: [
        {
          componentKey: "condition_note",
          type: "observation",
          label: "Condition note",
          required: true,
          config: {},
          validationRules: {},
          visibilityRules: {},
        },
      ],
    },
  });
  assert.equal(criado.status, 201, `modelo de checklist: ${JSON.stringify(criado.body)}`);
  const publicado = await gate.chamar("POST", `/api/v1/tenant/checklists/${criado.body.data.id}/publish`, {
    token: tokenAdmin,
    body: { expectedUpdatedAt: criado.body.data.updatedAt, applicability: regraSemEfeito() },
  });
  assert.equal(publicado.status, 200, `publicação: ${JSON.stringify(publicado.body)}`);
  const os = await gate.chamar("POST", "/api/v1/work-orders", {
    token: tokenAdmin,
    body: { service_details: { is_vehicle: false }, title: "OS do gate (B-MOBILE-GATE-CHAVE)", checklistId: criado.body.data.id },
  });
  assert.equal(os.status, 201, `OS: ${JSON.stringify(os.body)}`);
  const despacho = await gate.chamar("POST", "/api/v1/operations/dispatches", {
    token: tokenAdmin,
    body: { workOrderId: os.body.data.id, operatorUserId: alvoDoDespacho },
  });
  assert.equal(despacho.status, 201, `despacho: ${JSON.stringify(despacho.body)}`);
  const runs = await gate.chamar("GET", `/api/v1/mobile/checklist-runs?workOrderId=${os.body.data.id}`, { token: tokenAdmin });
  assert.equal(runs.status, 200, `runs: ${JSON.stringify(runs.body)}`);
  assert.equal(runs.body.data.length, 1, "o despacho não provisionou a vistoria");
  return { runId: runs.body.data[0].id as string, componentId: publicado.body.data.components[0].id as string };
}

async function chamarG1b(token: string, alvo: { runId: string; componentId: string }, clientActionId: string) {
  return gate.chamar("POST", "/api/v1/mobile/sync/checklist-actions", {
    token,
    body: {
      client_batch_id: `g1b-lote-${clientActionId}`,
      actions: [
        {
          client_action_id: clientActionId,
          type: "checklist.item_answer",
          local_created_at: "2026-11-14T03:00:00.000Z",
          payload: { run_id: alvo.runId, component_id: alvo.componentId, value: "Resposta do gate." },
        },
      ],
    },
  });
}

// B-LEG-M02-03c — G6: a lista estreita de custódias do pátio (GET, decidido por status como G1/G4).
async function chamarG6(token: string) {
  return gate.chamar("GET", "/api/v1/mobile/yard-processes", { token });
}

// G7: a AÇÃO de criação da vistoria de entrada (`checklist.yard_run_create`), decidida pelo resultado como G1b.
// O payload aceito pela rota é só `process_id` + `phase: "entry"` (B-LEG-M02-03b, T-07).
async function chamarG7(token: string, processId: string, clientActionId: string) {
  return gate.chamar("POST", "/api/v1/mobile/sync/checklist-actions", {
    token,
    body: {
      client_batch_id: `g7-lote-${clientActionId}`,
      actions: [
        {
          client_action_id: clientActionId,
          type: "checklist.yard_run_create",
          local_created_at: "2026-12-12T03:00:00.000Z",
          payload: { process_id: processId, phase: "entry" },
        },
      ],
    },
  });
}

// B-J5-ITENS-ENTRADA F2 — G8 já é a pré-entrada do guincho. G9 mede o
// POST real da composição: 403 bloqueia no módulo/permissão; qualquer outro
// status prova que os dois portões foram ultrapassados. O processo aleatório
// evita gravar cobrança durante o censo.
async function chamarG9(token: string) {
  return gate.chamar("POST", `/api/v1/impound-processes/${randomUUID()}/entry-charges`, {
    token,
    body: {
      client_action_id: randomUUID(),
      items: [{ service_catalog_id: randomUUID(), informed_quantity: "1.00" }],
    },
  });
}

// Semeia uma custódia ACTIVE_CUSTODY com modelo TRUCK publicado para a fase de entrada, pelo caminho real de
// cadastro + o registro de pátio do repositório em memória (o mesmo singleton que o app usa em memória). Sem
// concessão de recorte o serviço em memória é ORGANIZATION-wide (`resolveScope`), então o processo é alcançável
// por qualquer papel da organização: o que decide o G7 é a chave `impound:yard_checklist_create`, não o recorte.
async function semearCustodiaDePatio(tokenAdmin: string, orgId: string): Promise<string> {
  const { getMemoryImpoundChecklistLinkRepositoryForTests } = await import(
    "../src/modules/impound/impound.checklist-link.service.js"
  );
  const repo = getMemoryImpoundChecklistLinkRepositoryForTests();
  const criado = await gate.chamar("POST", "/api/v1/tenant/checklists", {
    token: tokenAdmin,
    body: {
      name: "Vistoria de pátio do gate (B-LEG-M02-03c)",
      type: "custom",
      schema: { vehicleInspectionType: "TRUCK" },
      components: [
        {
          componentKey: "condition_note",
          type: "observation",
          label: "Condition note",
          required: true,
          config: {},
          validationRules: {},
          visibilityRules: {},
        },
      ],
    },
  });
  assert.equal(criado.status, 201, `modelo de pátio: ${JSON.stringify(criado.body)}`);
  const publicado = await gate.chamar("POST", `/api/v1/tenant/checklists/${criado.body.data.id}/publish`, {
    token: tokenAdmin,
    body: { expectedUpdatedAt: criado.body.data.updatedAt, applicability: regraSemEfeito() },
  });
  assert.equal(publicado.status, 200, `publicação do modelo de pátio: ${JSON.stringify(publicado.body)}`);
  repo.registerYardTemplateForTests(orgId, "TRUCK", "custody_yard", publicado.body.data.id as string);
  const processId = randomUUID();
  repo.registerYardProcessForTests(orgId, processId, "TRUCK", {
    status: "ACTIVE_CUSTODY",
    hasServiceOrder: false,
    vehiclePlate: "GATE0C03",
    yardId: randomUUID(),
  });
  return processId;
}

async function medirTudo(): Promise<Medicao> {
  const papeis: Matriz["papeis"] = {};
  const brutos: Medicao["brutos"] = {};

  for (const papel of PAPEIS) {
    const ator = await atorCom(TODOS_OS_MODULOS, papel);
    const admin = gate.criarUsuario(ator.org.id, ["tenant_admin"]);
    const alvoDoDespacho = papel === "field_technician" ? ator.user.id : gate.criarUsuario(ator.org.id, ["field_technician"]).id;
    const tokenAdmin = await gate.token({ tenantId: ator.org.id, userId: admin.id, email: admin.email, roles: ["tenant_admin"] });

    const bootstrap = normalizarBootstrap(papel, await gate.chamar("GET", "/api/v1/mobile/bootstrap", { token: ator.token }));

    const r1 = await chamarG1(ator.token);
    const r4 = await chamarG4(ator.token);
    const idG1b = `g1b-${papel}-${randomUUID()}`;
    const g1b = decidirPorAcao(
      `${papel}/G1b`,
      await chamarG1b(ator.token, await novaRun(tokenAdmin, alvoDoDespacho), idG1b),
      idG1b,
      papel === "manager" ? "checklist_run_action_permission_required" : "permission_required",
    );
    const r6 = await chamarG6(ator.token);
    const idG7 = `g7-${papel}-${randomUUID()}`;
    const custodia = await semearCustodiaDePatio(tokenAdmin, ator.org.id);
    const g7 = decidirPorAcao(`${papel}/G7`, await chamarG7(ator.token, custodia, idG7), idG7);
    const r9 = await chamarG9(ator.token);

    papeis[papel] = {
      bootstrap,
      libera: {
        G1: decidirPorStatus(`${papel}/G1`, r1),
        G1b: g1b.libera,
        G4: decidirPorStatus(`${papel}/G4`, r4),
        G6: decidirPorStatus(`${papel}/G6`, r6),
        G7: g7.libera,
        G9: decidirPorStatus(`${papel}/G9`, r9),
      },
    };
    brutos[papel] = { G1: bruto(r1), G1b: g1b.bruto, G4: bruto(r4), G6: bruto(r6), G7: g7.bruto, G9: bruto(r9) };
  }

  // R2.1 — os casos de módulo, sempre com o administrador da organização (tem toda chave; só o módulo decide).
  const semModulo = (modulo: string) => TODOS_OS_MODULOS.filter((m) => m !== modulo);
  const casos: Array<{ nome: string; gate: Gate; modulos: readonly string[] }> = [
    { nome: "G1_sem_modulo", gate: "G1", modulos: semModulo("tenant_checklist") },
    { nome: "G1b_sem_modulo", gate: "G1b", modulos: semModulo("tenant_checklist") },
    { nome: "G4_so_approvals", gate: "G4", modulos: ["approvals"] },
    { nome: "G4_so_work_orders", gate: "G4", modulos: ["work_orders"] },
    { nome: "G4_nenhum", gate: "G4", modulos: semModulo("approvals").filter((m) => m !== "work_orders") },
    { nome: "G6_sem_modulo", gate: "G6", modulos: semModulo("patios") },
    { nome: "G7_sem_modulo", gate: "G7", modulos: semModulo("tenant_checklist") },
    { nome: "G9_sem_modulo", gate: "G9", modulos: semModulo("patios") },
  ];
  const modulos: Matriz["modulos"] = {};
  for (const caso of casos) {
    const ator = await atorCom(caso.modulos, "tenant_admin");
    const bootstrap = normalizarBootstrap(caso.nome, await gate.chamar("GET", "/api/v1/mobile/bootstrap", { token: ator.token }));
    let libera: boolean;
    let registro: Bruto;
    if (caso.gate === "G1" || caso.gate === "G6" || caso.gate === "G9") {
      const r = caso.gate === "G1"
        ? await chamarG1(ator.token)
        : caso.gate === "G6"
          ? await chamarG6(ator.token)
          : await chamarG9(ator.token);
      libera = decidirPorStatus(caso.nome, r);
      registro = bruto(r);
    } else if (caso.gate === "G4") {
      const r = await chamarG4(ator.token);
      libera = decidirPorStatus(caso.nome, r);
      registro = bruto(r);
    } else if (caso.gate === "G7") {
      // Sem o módulo a ação não chega ao corpo: o gate de módulo responde 403 antes. Alvo inexistente basta.
      const id = `${caso.nome}-${randomUUID()}`;
      const d = decidirPorAcao(caso.nome, await chamarG7(ator.token, randomUUID(), id), id);
      libera = d.libera;
      registro = d.bruto;
    } else {
      // Sem o módulo a run não nasce (a rota da run também é do módulo); a ação vai com alvo inexistente, e o gate
      // de módulo responde antes do corpo. Um 200 aqui cairia em "outro desfecho" e derrubaria a medição.
      const id = `${caso.nome}-${randomUUID()}`;
      const d = decidirPorAcao(caso.nome, await chamarG1b(ator.token, { runId: randomUUID(), componentId: randomUUID() }, id), id);
      libera = d.libera;
      registro = d.bruto;
    }
    modulos[caso.nome] = { gate: caso.gate, papel: "tenant_admin", bootstrap, libera };
    brutos[caso.nome] = { [caso.gate]: registro } as Record<Gate, Bruto>;
  }

  return {
    matriz: {
      _gerado_por:
        "tests/mobile-gate-chave-matriz.test.ts com UPDATE_MOBILE_GATE_FIXTURE=1 (B-MOBILE-GATE-CHAVE). Gerada pelo servidor; nunca editar à mão.",
      papeis,
      modulos,
    },
    brutos,
  };
}

function serializar(m: Matriz): string {
  return `${JSON.stringify(m, null, 2)}\n`;
}

test("T2 — a matriz papel × gate medida no servidor é a da fixture versionada", async () => {
  const { matriz } = await medir();
  const atual = serializar(matriz);

  if (process.env.UPDATE_MOBILE_GATE_FIXTURE === "1") {
    writeFileSync(FIXTURE, atual, "utf8");
  }

  assert.equal(existsSync(FIXTURE), true, `fixture ausente: ${FIXTURE} (gere com UPDATE_MOBILE_GATE_FIXTURE=1)`);
  const versionada = readFileSync(FIXTURE, "utf8").replace(/\r\n/g, "\n");
  assert.deepEqual(JSON.parse(versionada), JSON.parse(atual), "a fixture diverge do servidor; regenere com UPDATE_MOBILE_GATE_FIXTURE=1");
  assert.equal(Object.keys(matriz.papeis).length, 9);
  assert.equal(Object.keys(matriz.modulos).length, 8);
  for (const papel of PAPEIS) {
    assert.deepEqual(Object.keys(matriz.papeis[papel].libera).sort(), [...GATES].sort());
  }
});

test("B-LEG-M12-07 — a fixture mobile acompanha as permissões de financeiras por papel", async () => {
  const { matriz } = await medir();
  const versionada = JSON.parse(readFileSync(FIXTURE, "utf8")) as Matriz;
  const apenasFinanceiras = (permissions: readonly string[]) => permissions.filter((key) => key.startsWith("financial_institutions:"));

  for (const papel of PAPEIS) {
    assert.deepEqual(
      apenasFinanceiras(versionada.papeis[papel].bootstrap.permissions),
      apenasFinanceiras(matriz.papeis[papel].bootstrap.permissions),
      `${papel}: a fixture deve refletir exatamente as permissões de financeiras calculadas pelo servidor`,
    );
  }
});

test("T2 · R1.4 — G1b: o gestor passa no HTTP e é recusado na ação; o técnico de campo responde", async () => {
  const { matriz, brutos } = await medir();
  // A matriz primeiro: é ela que vai para a fixture, e é nela que decidir por status (M15) aparece.
  assert.equal(matriz.papeis.manager.libera.G1b, false, "manager: G1b");
  assert.equal(matriz.papeis.field_technician.libera.G1b, true, "field_technician: G1b");
  assert.equal(brutos.manager.G1b.status, 200);
  assert.equal(brutos.manager.G1b.balde, "rejected");
  assert.equal(brutos.manager.G1b.motivoDaAcao, "checklist_run_action_permission_required");
  assert.equal(brutos.field_technician.G1b.status, 200);
  assert.equal(brutos.field_technician.G1b.balde, "accepted");
});

test("T2 · R2.1 — módulo: qualquer um de approvals/work_orders libera o G4; sem o módulo, 403 module_not_enabled", async () => {
  const { matriz, brutos } = await medir();
  assert.equal(matriz.modulos.G4_so_approvals.libera, true);
  assert.equal(matriz.modulos.G4_so_work_orders.libera, true);
  for (const nome of ["G4_nenhum", "G1_sem_modulo", "G1b_sem_modulo", "G6_sem_modulo", "G7_sem_modulo"]) {
    const caso = matriz.modulos[nome];
    assert.equal(caso.libera, false, `${nome}: libera`);
    const r = brutos[nome][caso.gate];
    assert.equal(r.status, 403, `${nome}: status`);
    assert.equal(r.reason, "module_not_enabled", `${nome}: motivo`);
  }
});

// B-LEG-M02-03c — G6 (leitura da lista) e G7 (ação de criação), papel a papel, pela MESMA matriz da fixture.
test("T2-G6 — a lista de pátio abre para quem tem impound:read; finance não lê", async () => {
  const { matriz, brutos } = await medir();
  assert.equal(matriz.papeis.operator.libera.G6, true, "operator: G6");
  assert.equal(matriz.papeis.field_technician.libera.G6, true, "field_technician: G6");
  assert.equal(matriz.papeis.finance.libera.G6, false, "finance: G6");
  assert.equal(brutos.finance.G6.status, 403);
  assert.equal(brutos.finance.G6.reason, "permission_required");
});

test("T2-G7 — só quem tem impound:yard_checklist_create cria; operator é recusado na ação", async () => {
  const { matriz, brutos } = await medir();
  assert.equal(matriz.papeis.field_technician.libera.G7, true, "field_technician: G7");
  assert.equal(matriz.papeis.tenant_admin.libera.G7, true, "tenant_admin: G7");
  assert.equal(matriz.papeis.operator.libera.G7, false, "operator: G7");
  assert.equal(brutos.field_technician.G7.status, 200);
  assert.equal(brutos.field_technician.G7.balde, "accepted");
  assert.equal(brutos.operator.G7.status, 200);
  assert.equal(brutos.operator.G7.balde, "rejected");
  assert.equal(brutos.operator.G7.motivoDaAcao, "permission_required");
});

// ── J-561, C3-01: o arnês do `platform_admin` da prova com perfil real (Emenda 2, E2.2) está no repositório ────────

const ARNES_PLATFORM_ADMIN = "tests/helpers/mobile-gate-chave-platform-admin.ts";

test("T2 · E2.2 — o arnês do platform_admin está no repositório, recusa o que não é o banco descartável declarado, e a evidência aponta para ele", async () => {
  const { conferirBancoDescartavel, PLATFORM_ADMIN_EMAIL } = await import("./helpers/mobile-gate-chave-platform-admin.js");
  const descartavel = "postgresql://postgres@127.0.0.1:55644/erp_prova?schema=public";
  assert.equal(conferirBancoDescartavel(descartavel, "127.0.0.1:55644/erp_prova"), null, "o banco descartável declarado passa");
  const recusas: Array<[string, string | undefined, string | undefined]> = [
    ["sem declaração", descartavel, undefined],
    ["a 5432 é a base viva", "postgresql://postgres@127.0.0.1:5432/erp_techsolutions", "127.0.0.1:5432/erp_techsolutions"],
    ["host que não é 127.0.0.1", "postgresql://postgres@db.exemplo.com:55644/erp_prova", "127.0.0.1:55644/erp_prova"],
    ["banco diferente do declarado", "postgresql://postgres@127.0.0.1:55644/erp_outro", "127.0.0.1:55644/erp_prova"],
    ["porta implícita", "postgresql://postgres@127.0.0.1/erp_prova", "127.0.0.1:55644/erp_prova"],
    ["sem DATABASE_URL", undefined, "127.0.0.1:55644/erp_prova"],
  ];
  for (const [caso, url, declarado] of recusas) {
    assert.notEqual(conferirBancoDescartavel(url, declarado), null, `${caso}: o arnês tinha de recusar`);
  }
  assert.equal(PLATFORM_ADMIN_EMAIL, "plataforma-pa.demo@example.com");
  for (const doc of ["perfil-real-antes.md", "perfil-real-depois.md"]) {
    const texto = readFileSync(path.resolve(path.dirname(ESTE_ARQUIVO), "../agent-orchestration/omega/evidencias/B-MOBILE-GATE-CHAVE", doc), "utf8");
    assert.ok(texto.includes(ARNES_PLATFORM_ADMIN), `${doc} não aponta para ${ARNES_PLATFORM_ADMIN}`);
  }
});
