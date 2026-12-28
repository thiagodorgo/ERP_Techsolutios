// B-LEG-M03-03r (fatia 03r) — recorte de pátio da cobrança, sem banco (job `backend`):
//   T-R-HELPER — o helper do portão: só o 404 do impound vira o 404 da cobrança; outro erro passa intacto;
//   T-R-SVC-01 a T-R-SVC-11 — cada método de ator chama o leitor ANTES de qualquer acesso (repositório, tarifa,
//     catálogo, unidade de quitação/remoção, leitor de contas): com o leitor que recusa, 404 e nenhuma outra chamada;
//   T-R-GUARD — catraca: todo método público `async` de ator da cobrança passa pelo portão uma vez; cada escritor de
//     ator tem a sua guarda na transação; os replays e as leituras de dinheiro têm a sua âncora;
//   T-R-PERM — os portões de permissão das rotas de cobrança são os da main, na mesma ordem;
//   T-R3-CT-01 — o registro da entrada delega à unidade (com o ator) sem ler o recibo antes dela.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { ChargeCommentsService } from "../src/modules/charging/charge.comments.js";
import { assertChargeProcessInScope, chargeProcessNotFoundError } from "../src/modules/charging/charge.process-access.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import { ChargeError, type ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

const ACTOR: ChargeActorContext = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  roles: ["manager"],
  permissions: ["charging:create", "charging:read", "charging:settle"],
};
const PROCESS_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_ID = "44444444-4444-4444-8444-444444444444";

const impoundNotFound = () => new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");

test("T-R-HELPER 404 do impound vira 404 da cobrança; outro erro passa", async () => {
  const seen: Array<[ChargeActorContext, string]> = [];
  await assertChargeProcessInScope(ACTOR, PROCESS_ID, async (actor, id) => {
    seen.push([actor as ChargeActorContext, id]);
    return {};
  });
  assert.deepEqual(seen, [[ACTOR, PROCESS_ID]], "o leitor recebe o ator e o processo");

  await assert.rejects(
    () => assertChargeProcessInScope(ACTOR, PROCESS_ID, async () => { throw impoundNotFound(); }),
    (error: unknown) => {
      assert.ok(error instanceof ChargeError);
      assert.deepEqual(
        { status: error.statusCode, code: error.code, reason: error.reason, message: error.message },
        { status: 404, code: "CHARGE_PROCESS_NOT_FOUND", reason: "process_not_found", message: "Custody process was not found." },
      );
      return true;
    },
  );
  const custom = new ChargeError(404, "CHARGE_SETTLEMENT_NOT_FOUND", "settlement_not_found", "Settlement was not found.");
  await assert.rejects(() => assertChargeProcessInScope(ACTOR, PROCESS_ID, async () => { throw impoundNotFound(); }, () => custom), (error) => error === custom);

  for (const other of [
    new ImpoundError(403, "IMPOUND_FORBIDDEN", "forbidden", "Forbidden."),
    new ImpoundError(404, "IMPOUND_PHOTO_NOT_FOUND", "not_found", "Photo was not found."),
    new Error("falha de infraestrutura"),
  ]) {
    await assert.rejects(() => assertChargeProcessInScope(ACTOR, PROCESS_ID, async () => { throw other; }), (error) => error === other, "outro erro passa intacto");
  }
  assert.deepEqual(
    { ...chargeProcessNotFoundError() },
    { ...new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.") },
  );
});

// Espião genérico: qualquer chamada a qualquer método fica registrada e falha (nada deveria ser chamado).
function spy(label: string, calls: string[]): any {
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (property === "then") return undefined;
        return (..._args: unknown[]) => {
          calls.push(`${label}.${String(property)}`);
          return Promise.reject(new Error(`${label}.${String(property)} não deveria ser chamado antes do portão`));
        };
      },
    },
  );
}

function refusingWorld() {
  const calls: string[] = [];
  const readerCalls: string[] = [];
  const reader = async (actor: unknown, processId: string) => {
    readerCalls.push(`${(actor as ChargeActorContext).userId}:${processId}`);
    throw impoundNotFound();
  };
  const service = new ChargeService(
    spy("repository", calls),
    async () => {
      calls.push("resolveTariff");
      return undefined;
    },
    async () => {
      calls.push("resolveCatalogMeta");
      return undefined;
    },
    spy("catalog", calls),
    async () => {
      calls.push("settlementUnit");
      return spy("settlementRunner", calls);
    },
    async () => {
      calls.push("accountReader");
      return spy("accountReader", calls);
    },
    async () => {
      calls.push("removalUnit");
      return spy("removalRunner", calls);
    },
    reader,
  );
  const comments = new ChargeCommentsService(spy("comments", calls), reader);
  return { calls, readerCalls, service, comments };
}

const SERVICE_CASES: ReadonlyArray<readonly [string, string, string, (w: ReturnType<typeof refusingWorld>) => Promise<unknown>]> = [
  ["01", "list", "process_not_found", (w) => w.service.list(ACTOR, PROCESS_ID)],
  ["02", "createManual", "process_not_found", (w) => w.service.createManual(ACTOR, PROCESS_ID, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" })],
  [
    "03",
    "createWithItem",
    "process_not_found",
    (w) => w.service.createWithItem(ACTOR, PROCESS_ID, { kind: "ADDITIONAL", serviceCatalogId: OTHER_ID, informedQuantity: "12.00" }),
  ],
  ["14", "submitManual", "process_not_found", (w) => w.service.submitManual(ACTOR, PROCESS_ID, { kind: "ADDITIONAL", unit_amount: "40.00", client_action_id: OTHER_ID }, false)],
  ["04", "getStatement", "process_not_found", (w) => w.service.getStatement(ACTOR, PROCESS_ID)],
  ["05", "createRemoval", "process_not_found", (w) => w.service.createRemoval(ACTOR, PROCESS_ID, { client_action_id: OTHER_ID })],
  [
    "06",
    "settle",
    "process_not_found",
    (w) => w.service.settle(ACTOR, PROCESS_ID, { account_id: OTHER_ID, payment_method: "cash", amount: "40.00", client_action_id: OTHER_ID }),
  ],
  ["15", "getSettlementPreview", "process_not_found", (w) => w.service.getSettlementPreview(ACTOR, PROCESS_ID)],
  ["07", "getSettlementReceipt", "settlement_not_found", (w) => w.service.getSettlementReceipt(ACTOR, PROCESS_ID, OTHER_ID)],
  ["17", "getSettlementReceiptDetail", "settlement_not_found", (w) => w.service.getSettlementReceiptDetail(ACTOR, PROCESS_ID, OTHER_ID)],
  [
    "16",
    "reverseSettlement",
    "settlement_not_found",
    (w) => w.service.reverseSettlement(ACTOR, PROCESS_ID, OTHER_ID, { client_action_id: OTHER_ID, reason: "Veículo errado" }),
  ],
  ["12", "getSettlementReceiptLogo", "settlement_not_found", (w) => w.service.getSettlementReceiptLogo(ACTOR, PROCESS_ID, OTHER_ID)],
  ["13", "listSettlementReceipts", "process_not_found", (w) => w.service.listSettlementReceipts(ACTOR, PROCESS_ID)],
  ["18", "listSettlementReversalSpots", "settlement_not_found", (w) => w.service.listSettlementReversalSpots(ACTOR, PROCESS_ID, OTHER_ID)],
  ["08", "ChargeCommentsService.list", "process_not_found", (w) => w.comments.list(ACTOR, PROCESS_ID)],
  ["09", "ChargeCommentsService.create", "process_not_found", (w) => w.comments.create(ACTOR, PROCESS_ID, { body: "Observação" })],
  ["10", "getEntryComposition", "process_not_found", (w) => w.service.getEntryComposition(ACTOR, PROCESS_ID)],
  [
    "11",
    "registerEntryComposition",
    "process_not_found",
    (w) => w.service.registerEntryComposition(ACTOR, PROCESS_ID, { clientActionId: OTHER_ID, exemptionReason: "Isento por convênio" }),
  ],
];

for (const [id, method, reason, run] of SERVICE_CASES) {
  test(`T-R-SVC-${id} ${method} chama o leitor antes de qualquer acesso`, async () => {
    const w = refusingWorld();
    await assert.rejects(
      () => run(w),
      (error: unknown) => {
        assert.ok(error instanceof ChargeError, `esperado ChargeError, veio ${String(error)}`);
        assert.equal(error.statusCode, 404);
        assert.equal(error.reason, reason);
        return true;
      },
    );
    assert.deepEqual(w.readerCalls, [`${ACTOR.userId}:${PROCESS_ID}`], "o leitor do portão foi chamado uma vez, com o ator e o processo");
    assert.deepEqual(w.calls, [], "nada além do leitor foi tocado antes do portão");
  });
}

type ActorMethod = { readonly className: string; readonly name: string; readonly body: string };

function actorMethods(file: string): ActorMethod[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  const found: ActorMethod[] = [];
  source.forEachChild((node) => {
    if (!ts.isClassDeclaration(node) || !node.name) return;
    for (const member of node.members) {
      if (!ts.isMethodDeclaration(member) || !member.body) continue;
      const modifiers = ts.getModifiers(member) ?? [];
      const isAsync = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword);
      const isHidden = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword);
      const first = member.parameters[0];
      if (!isAsync || isHidden || !first || !first.type) continue;
      if (first.name.getText(source) !== "actor" || first.type.getText(source) !== "ChargeActorContext") continue;
      found.push({ className: node.name.text, name: member.name.getText(source), body: member.body.getText(source) });
    }
  });
  return found;
}

const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

test("T-R-GUARD todo método de ator da cobrança passa pelo portão", () => {
  const service = actorMethods("src/modules/charging/charge.service.ts");
  const comments = actorMethods("src/modules/charging/charge.comments.ts");
  assert.deepEqual(
    service.map((method) => method.name).sort(),
    [
      "createManual",
      "createRemoval",
      "createWithItem",
      "getEntryComposition",
      "getSettlementPreview",
      "getSettlementReceipt",
      "getSettlementReceiptDetail",
      "getSettlementReceiptLogo",
      "getStatement",
      "list",
      "listSettlementReceipts",
      "listSettlementReversalSpots",
      "registerEntryComposition",
      "reverseSettlement",
      "settle",
      "submitManual",
    ],
    "os métodos de ator da ChargeService, incluindo a leitura de vagas para o estorno",
  );
  assert.deepEqual(comments.map((method) => method.name).sort(), ["create", "list"], "os 2 métodos de ator da ChargeCommentsService");
  const withoutGate = [...service, ...comments].filter((method) => occurrences(method.body, "assertProcessInScope(") !== 1);
  assert.deepEqual(
    withoutGate.map((method) => `${method.className}.${method.name}`),
    [],
    "cada método de ator chama assertProcessInScope( exatamente uma vez",
  );

  // R3 — a guarda dentro da transação de cada escritor de ator, a autorização dos replays e as unidades de leitura:
  // uma âncora por ato (uma segunda guarda no mesmo ato mascararia a mutação da primeira).
  const anchors: ReadonlyArray<readonly [string, string]> = [
    ["src/modules/charging/charge-prisma.repository.ts", "// recorte-patio-03r tx-manual"],
    ["src/modules/charging/charge-prisma.repository.ts", "// recorte-patio-03r tx-item"],
    ["src/modules/charging/charge-prisma.repository.ts", "// recorte-patio-03r tx-entry"],
    ["src/modules/charging/charge.service.ts", "// recorte-patio-03r tx-removal"],
    ["src/modules/charging/charge.service.ts", "// recorte-patio-03r tx-settle"],
    ["src/modules/charging/charge.service.ts", "// recorte-patio-03r preview-tx"],
    ["src/modules/charging/charge.settlement-reversal.ts", "// recorte-patio tx-reverse"],
    ["src/modules/charging/charge.service.ts", "// recorte-patio-03r read-reverse"],
    ["src/modules/charging/charge.service.ts", "// recorte-patio-03r replay-reverse"],
    ["src/modules/charging/charge.service.ts", "// recorte-patio-03r replay-removal"],
    ["src/modules/charging/charge.service.ts", "// recorte-patio-03r replay-settle"],
    ["src/modules/charging/charge.service.ts", "// recorte-patio-03r read-ledger"],
    ["src/modules/charging/charge.service.ts", "// recorte-patio-03r read-statement"],
    ["src/modules/charging/charge.comments.ts", "// recorte-patio-03r tx-comment"],
    ["src/modules/core-saas/services/user-access-scope.service.ts", "FOR NO KEY UPDATE /* recorte-patio-03r scope-replace */"],
  ];
  const missing = anchors.filter(([file, anchor]) => occurrences(read(file), anchor) !== 1).map(([file, anchor]) => `${file}: ${anchor}`);
  assert.deepEqual(missing, [], "cada âncora da guarda na transação existe exatamente uma vez");
});

const EXPECTED_ROUTE_GATES = [
  "GET /impound-processes/:processId/entry-charges M03_SCREEN_PERMISSIONS.charges",
  "POST /impound-processes/:processId/entry-charges CHARGING_PERMISSIONS.entryItems M03_SCREEN_PERMISSIONS.charges",
  "GET /impound-processes/:processId/entry-charge-options CHARGING_PERMISSIONS.entryItems M03_SCREEN_PERMISSIONS.charges",
  "GET /impound-processes/:processId/charge-comments CHARGING_PERMISSIONS.read M03_SCREEN_PERMISSIONS.charges",
  "POST /impound-processes/:processId/charge-comments CHARGING_PERMISSIONS.create M03_SCREEN_PERMISSIONS.charges",
  "GET /impound-processes/:processId/charges CHARGING_PERMISSIONS.read M03_SCREEN_PERMISSIONS.charges",
  "GET /impound-processes/:processId/charges/statement CHARGING_PERMISSIONS.read M03_SCREEN_PERMISSIONS.charges requireProjectionPermissionWhenAsOf",
  "POST /impound-processes/:processId/charges/removal CHARGING_PERMISSIONS.create M03_SCREEN_PERMISSIONS.charges",
  "POST /impound-processes/:processId/charges CHARGING_PERMISSIONS.create M03_SCREEN_PERMISSIONS.charges",
  // B-FECHA-BALCAO-QUITACAO-TELA — a prévia: os mesmos dois portões do ato, nenhuma chave nova.
  "GET /impound-processes/:processId/charges/settlement-preview CHARGING_PERMISSIONS.settle M03_SCREEN_PERMISSIONS.settlement",
  "POST /impound-processes/:processId/charges/settle CHARGING_PERMISSIONS.settle M03_SCREEN_PERMISSIONS.settlement",
  // B-LEG-M03-04d — a lista de recibos do processo: os mesmos dois portões da leitura por id, nenhuma chave nova.
  'GET /impound-processes/:processId/settlement-receipts "impound:read" M03_SCREEN_PERMISSIONS.financialReceipt',
  'GET /impound-processes/:processId/settlement-receipt/:id "impound:read" M03_SCREEN_PERMISSIONS.financialReceipt',
  // B-LEG-M03-08a — o estorno da quitação: a chave do estorno e a tela da quitação, nenhuma chave nova.
  "POST /impound-processes/:processId/settlement-receipt/:id/reverse M03_POWER_PERMISSIONS.reverseSettlement M03_SCREEN_PERMISSIONS.settlement",
  "GET /impound-processes/:processId/settlement-receipt/:id/reverse/spots M03_POWER_PERMISSIONS.reverseSettlement M03_SCREEN_PERMISSIONS.settlement",
  // B-LEG-M03-04b (F2b) — o logo congelado do recibo: os mesmos dois portões da leitura do recibo, nenhuma chave nova.
  'GET /impound-processes/:processId/settlement-receipt/:id/logo "impound:read" M03_SCREEN_PERMISSIONS.financialReceipt',
];

test("T-R-PERM portões de permissão das rotas de cobrança iguais", () => {
  const source = read("src/modules/charging/charge.routes.ts");
  assert.match(source, /router\.get\(\s*"\/impound-processes\/:processId\/entry-charges",\s*requireAnyPermission\(\[CHARGING_PERMISSIONS\.read, CHARGING_PERMISSIONS\.entryItems\]\)/);
  const routes: string[] = [];
  for (const match of source.matchAll(/router\.(get|post|put|patch|delete)\(\s*"([^"]+)"([\s\S]*?)handleAsyncRoute/g)) {
    const gates = [...match[3]!.matchAll(/requirePermission\(([^)]+)\)|requireProjectionPermissionWhenAsOf/g)].map(
      (gate) => gate[1] ?? "requireProjectionPermissionWhenAsOf",
    );
    routes.push(`${match[1]!.toUpperCase()} ${match[2]} ${gates.join(" ")}`);
  }
  assert.deepEqual(routes, EXPECTED_ROUTE_GATES, "portões de permissão esperados, na mesma ordem");
});

test("T-R3-CT-01 registerEntryComposition do serviço não lê recibo antes da unidade", async () => {
  const calls: string[] = [];
  const unitInputs: unknown[] = [];
  const repository = new Proxy(
    {},
    {
      get(_target, property) {
        if (property === "then") return undefined;
        return async (...args: unknown[]) => {
          calls.push(String(property));
          if (property === "registerEntryComposition") {
            unitInputs.push(args[0]);
            return { receipt: { exempt: true, chargeIds: [] }, charges: [], idempotentReplay: false };
          }
          return undefined;
        };
      },
    },
  );
  const service = new ChargeService(
    repository as never,
    async () => undefined,
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async () => ({}),
  );
  await service.registerEntryComposition(ACTOR, PROCESS_ID, { clientActionId: OTHER_ID, exemptionReason: "Isento por convênio" });
  assert.deepEqual(calls, ["registerEntryComposition"], "a unidade é a primeira e única leitura/escrita do registro (o replay vive dentro dela)");
  assert.deepEqual((unitInputs[0] as { scopeActor?: unknown }).scopeActor, ACTOR, "a unidade recebe o ator autenticado para a guarda na transação");
});
