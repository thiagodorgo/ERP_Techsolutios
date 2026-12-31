import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryImpoundRepositoryForTests, ImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext, ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { assertLegacyConferenceBeforeExitTx, type LegacyExitDailiesCloser } from "../src/modules/impound/legacy-exit-guard.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

// B-LEG-M03-CONFERENCIA-PERIODO, CA-16 — GUARDA DE FONTE: todo ato que encerra a custódia de um veículo passa pela
// conferência do sistema antigo. ALCANCE DECLARADO: gravação de `status` FINAL em src/modules/{impound,release,auction}/
// *-prisma.repository.ts, por literal, dentro do `data` de impoundProcess.update/updateMany. As três portas:
//   liberação  → assertLegacyBilledPeriodConfirmedTx, na mesma função;
//   outras     → assertLegacyConferenceBeforeExitTx, na mesma função;
//   leilão     → a função do SERVIÇO que chama o ato fecha as diárias antes e recusa com `.errors > 0` (em conferência o
//                fechamento devolve erro) E o repositório relê o livro sob a trava (assertDailiesClosedTx) antes de gravar.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// AUCTIONED não encerra a custódia, mas é a venda: registra o arrematante e congela a dívida.
const FINAL = new Set(["AUCTIONED", "RELEASED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "AUCTION_CLOSED", "DIRECT_RECYCLING"]);
const GATES = ["assertLegacyBilledPeriodConfirmedTx", "assertLegacyConferenceBeforeExitTx"] as const;
// Ato posterior a outro que já passou pela porta: a origem dele só existe depois do ato nomeado.
const AFTER_GATED: Readonly<Record<string, string>> = {
  recordAuctionPickupAtomic: "a retirada do arrematante só parte de AUCTION_CLOSED, que closeAuctionAtomic grava com a porta",
};

type Act = { readonly file: string; readonly fn: string; readonly status: string; readonly body: string };

function parse(relative: string): ts.SourceFile {
  return ts.createSourceFile(relative, readFileSync(path.join(ROOT, relative), "utf8"), ts.ScriptTarget.Latest, true);
}
function methodOf(node: ts.Node): ts.MethodDeclaration | undefined {
  for (let current: ts.Node | undefined = node; current; current = current.parent) if (ts.isMethodDeclaration(current)) return current;
  return undefined;
}

function custodyEndingActs(): Act[] {
  const acts: Act[] = [];
  for (const module of ["impound", "release", "auction"]) {
    const dir = `src/modules/${module}`;
    for (const name of readdirSync(path.join(ROOT, dir)).filter((entry) => entry.endsWith("prisma.repository.ts"))) {
      const source = parse(`${dir}/${name}`);
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && node.name.getText() === "status" && ts.isStringLiteralLike(node.initializer) && FINAL.has(node.initializer.text)) {
          let call: ts.Node | undefined = node;
          while (call && !ts.isCallExpression(call)) call = call.parent;
          const method = methodOf(node);
          if (call && method && /impoundProcess\.update(Many|ManyAndReturn)?$/.test((call as ts.CallExpression).expression.getText())) {
            acts.push({ file: `${dir}/${name}`, fn: method.name.getText(), status: node.initializer.text, body: method.getText() });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
  return acts;
}

function auctionServiceCallersWithoutGate(fn: string): string[] | undefined {
  const callers: string[] = [];
  let found = 0;
  for (const name of readdirSync(path.join(ROOT, "src/modules/auction")).filter((entry) => entry.endsWith(".service.ts"))) {
    const visit = (node: ts.Node): void => {
      if (ts.isMethodDeclaration(node) && node.getText().includes(`repository.${fn}(`)) {
        found += 1;
        const text = node.getText();
        // A conta pode estar na própria função ou num auxiliar privado do mesmo serviço que a função chama.
        const helpers = [...text.matchAll(/this\.(\w+)\(/g)].map((match) => match[1]!);
        const bodies = [text];
        ts.forEachChild(node.parent, (member) => {
          if (ts.isMethodDeclaration(member) && helpers.includes(member.name.getText())) bodies.push(member.getText());
        });
        if (!bodies.some((body) => /\.errors > 0\) (\{\s*)?throw/.test(body))) callers.push(`${name}:${node.name.getText()}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(`src/modules/auction/${name}`));
  }
  return found === 0 ? undefined : callers;
}

test("saidas: todo ato que encerra custodia passa pela conferencia", () => {
  const acts = custodyEndingActs();
  const known = acts.map((act) => `${act.fn}:${act.status}`).sort();
  for (const expected of [
    "closeAuctionAtomic:AUCTION_CLOSED", "consumeReleaseAtomic:RELEASED", "performJudicialExit:RELEASED_BY_COURT",
    "performOtherDestinationExit:TRANSFERRED_OUT", "recordSaleAtomic:AUCTIONED", "reclassifyScrapAtomic:DIRECT_RECYCLING", "reclassifyUnrecoverableAtomic:DIRECT_RECYCLING",
  ]) assert.ok(known.includes(expected), `a varredura deixou de achar ${expected}: ${known.join(", ")}`);

  const open: string[] = [];
  for (const act of acts) {
    if (act.fn in AFTER_GATED) continue;
    if (act.file.startsWith("src/modules/auction/")) {
      // O ato pode fechar as diárias na própria transação, sob a trava, e barrar antes de gravar o estado final.
      const update = act.body.indexOf("this.client.impoundProcess.update(");
      const closing = act.body.search(/const closing = await closeDailiesInReleaseTransaction\([^;]*;\s*if \(closing\.errors > 0\) throw /);
      const ungated = closing >= 0 && closing < update ? [] : auctionServiceCallersWithoutGate(act.fn);
      if (ungated === undefined || ungated.length > 0) open.push(`${act.file} ${act.fn} (${ungated?.join(", ") ?? "sem chamador no serviço"})`);
      const reread = act.body.indexOf("await this.assertDailiesClosedTx(");
      if (reread < 0 || reread > act.body.indexOf("this.client.impoundProcess.update(")) open.push(`${act.file} ${act.fn} (não relê o livro sob a trava)`);
      continue;
    }
    // A porta vem ANTES da gravação do estado final e é aguardada.
    const gate = GATES.map((name) => act.body.indexOf(`await ${name}(`)).find((index) => index >= 0) ?? -1;
    if (gate < 0 || gate > act.body.indexOf(`status: "${act.status}"`)) open.push(`${act.file} ${act.fn}`);
  }
  assert.deepEqual(open, [], "ato que encerra custódia sem passar pela conferência do sistema antigo");
});

// ── a trava, sem banco ──────────────────────────────────────────────────────────────────────────────────────
function txWith(input: { mapped: number; promoted?: number; check?: { status: string; through?: string; other: string | null } }) {
  return {
    legacyRecordMap: { count: async () => input.mapped },
    historicalLink: { count: async () => input.promoted ?? 0 },
    legacyBilledPeriodCheck: {
      findFirst: async () => input.check
        ? { status: input.check.status, checked_at: new Date(), legacy_billed_through: input.check.through ? new Date(`${input.check.through}T00:00:00Z`) : null, other_charges: input.check.other }
        : null,
    },
    $queryRaw: async () => [{ paid_on: "2026-06-15" }], // quem pagou tudo no antigo também sai: a data não prende
  } as never;
}
const reasonIs = (reason: string) => (error: unknown): boolean =>
  (error as { statusCode?: number }).statusCode === 409 && (error as { reason?: string }).reason === reason;

test("saidas: pendente e promovido nao saem; comum sai", async () => {
  const run = (input: Parameters<typeof txWith>[0]) => assertLegacyConferenceBeforeExitTx(txWith(input), randomUUID(), randomUUID());
  await assert.rejects(run({ mapped: 1 }), reasonIs("legacy_billed_period_unconfirmed"));
  await assert.rejects(run({ mapped: 1, check: { status: "divergent", other: null } }), reasonIs("legacy_billed_period_unconfirmed"));
  await assert.rejects(run({ mapped: 1, check: { status: "confirmed", through: "2026-06-14", other: null } }), reasonIs("legacy_billed_period_unconfirmed"), "sem resposta");
  await run({ mapped: 1, check: { status: "confirmed", through: "2026-06-14", other: "none" } });
  await run({ mapped: 0 });
  await assert.rejects(run({ mapped: 0, promoted: 1 }), reasonIs("legacy_billed_period_unconfirmed"));
  await run({ mapped: 0, promoted: 1, check: { status: "confirmed", through: "2026-06-14", other: "none" } });
});

test("saidas: outro destino fecha as diarias do veiculo do antigo antes de gravar", async () => {
  resetImpoundRuntimeForTests();
  const repo = getMemoryImpoundRepositoryForTests();
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:approve"] as ImpoundActorContext["permissions"] };
  const now = new Date();
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId: actor.tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal", enteredAt: new Date(now.getTime() - 60_000), custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
  repo.seedProcessForTests(process);
  const calls: unknown[][] = [];
  const authorization = await authorizedExit(actor, process.id);
  const exit = (result: { hold: boolean; errors: number }) => {
    const closer: LegacyExitDailiesCloser = async (...args) => { calls.push(args); return result; };
    const service = new ImpoundService(repo, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, closer);
    return service.exitToOtherDestination(actor, process.id, { destination_type: "OTHER", exit_at: now.toISOString(), reason: "Saída de teste", ...authorization });
  };
  await assert.rejects(exit({ hold: true, errors: 0 }), reasonIs("legacy_billed_period_unconfirmed"));
  await assert.rejects(exit({ hold: false, errors: 1 }), reasonIs("legacy_daily_charges_unpostable"));
  assert.equal((await repo.findProcessById(actor.tenantId, process.id))?.status, "ACTIVE_CUSTODY", "recusa não grava");
  assert.equal((await exit({ hold: false, errors: 0 })).process.status, "TRANSFERRED_OUT");
  const [tenantId, processId, until, by] = calls[2]!;
  assert.deepEqual([tenantId, processId, by], [actor.tenantId, process.id, actor.userId]);
  assert.ok((until as Date).getTime() >= now.getTime(), "fecha até a hora do registro, não até a data digitada");
});
