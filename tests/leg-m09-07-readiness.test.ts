import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createHash } from "node:crypto";
import { evaluateM09CutoverReadiness, type M09CutoverReadinessInput } from "../src/modules/legacy-import/m09-cutover-readiness.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n").trimEnd().split("\n");
const shared = ["veiculos.ve_motivo_chamado", "veiculos.ve_cid_origem", "veiculos.ve_cid_destino", "veiculos.ve_uf_origem", "veiculos.ve_uf_destino", "veiculos_autorizados.va_placa_reboque"];
const expected = [
  "patio-entrada-saida-024 patio-entrada-saida-025 patio-entrada-saida-026 patio-entrada-saida-027 patio-entrada-saida-028 patio-entrada-saida-036 patio-entrada-saida-043 patio-entrada-saida-044 cobranca-pagamento-007 cobranca-pagamento-024 usuarios-acesso-016 usuarios-acesso-018 usuarios-acesso-027 usuarios-acesso-028 usuarios-acesso-029 usuarios-acesso-030 usuarios-acesso-031 usuarios-acesso-046",
  "cadastros-1-003 cadastros-1-016 cadastros-2-005 cadastros-2-010 cadastros-2-011 tela-principal-009 tela-principal-010 tela-principal-011 tela-principal-045 usuarios-fiscal-dash-009",
  "E-006 E-009 E-010 E-011 E-012 E-013 E-029 E-035 E-037 E-044 E-049 E-050 E-057 E-063 E-068 E-069 E-078 E-082 E-088 E-094 E-104 E-108 E-128 E-164 E-204",
].map((s) => s.split(" "));
function rows() {
  const lines = read("docs/migracao-legado/m09/rastreabilidade.csv");
  assert.equal(lines.shift(), "item_id;bloco;como_resolve;evidence_ref;evidence_kind;status");
  return lines.map((line) => { const cells = line.split(";"); assert.equal(cells.length, 6); return cells; });
}
function uniqueExact(actual: string[], wanted: string[]) {
  assert.equal(new Set(actual).size, actual.length, "ids duplicados");
  assert.deepEqual([...actual].sort(), [...wanted].sort(), "conjunto divergente");
}

// Evidências parciais: não alteram o status das linhas do CSV.
const cadastroEvidence = [
  { id: "usuarios-acesso-029", ref: "tests/b-app-autoridade-a-portal-login.test.ts:28", assertion: 'principal_kind, "authority"' },
  { id: "usuarios-acesso-030", ref: "frontend/tests/reboques.smoke.test.tsx:240", assertion: "assert.match(html, /Novo reboque/)" },
  { id: "E-049", ref: "tests/leg-m09-03-registry-db.test.ts:183", assertion: 'assert.equal(rawVehicle?.plate, "ABC1D23")' },
  { id: "usuarios-acesso-031", ref: "tests/leg-m09-03-registry-db.test.ts:271", assertion: "assert.equal(d.userId, undefined)" },
  { id: "E-035", ref: "tests/leg-m09-03-registry-db.test.ts:272", assertion: "?.user_id, null)" },
  { id: "usuarios-acesso-018", ref: "tests/leg-m09-03-registry-db.test.ts:427", assertion: 'assert.equal(r1.status, 201' },
  { id: "E-068", ref: "tests/leg-m09-03-registry-db.test.ts:431", assertion: "assert.equal(r1b.json.data.id, r1.json.data.id" },
] as const;

function checkCadastroEvidence(entry: { id: string; ref: string; assertion: string }) {
  assert.ok(rows().some(([id, owner]) => id === entry.id && (owner === "B-LEG-M09-02" || owner === "B-LEG-M09-03")), entry.id);
  const match = /^(.*):(\d+)$/.exec(entry.ref);
  assert.ok(match, `${entry.id}: referência inválida`);
  const line = read(match[1]!)[Number(match[2]) - 1];
  assert.ok(line?.includes("assert.") && line.includes(entry.assertion), `${entry.id}: asserção ausente em ${entry.ref}`);
}

test("T-07A-CAD referências nominais resolvem para asserções; referência ausente é recusada", () => {
  uniqueExact(cadastroEvidence.map(({ id }) => id), ["usuarios-acesso-029", "usuarios-acesso-030", "E-049", "usuarios-acesso-031", "E-035", "usuarios-acesso-018", "E-068"]);
  assert.equal(new Set(cadastroEvidence.map(({ ref }) => ref)).size, cadastroEvidence.length, "referência genérica repetida entre IDs");
  for (const entry of cadastroEvidence) checkCadastroEvidence(entry);
  assert.throws(() => checkCadastroEvidence({ ...cadastroEvidence[0], ref: "tests/inexistente.test.ts:1" }));
  assert.throws(() => checkCadastroEvidence({ ...cadastroEvidence[0], ref: "tests/leg-m09-03-registry-db.test.ts:174" }), /asserção ausente/);
});

test("T-07A-01 censo M09 expande 61 linhas-fonte para 151 itens únicos", () => {
  const data = rows(); assert.equal(data.length, 61);
  for (const row of data) {
    assert.ok(row[1] && row[2] && row[3] && row[4] && row[5]);
    assert.ok(["pendente", "comprovado"].includes(row[5]!));
    if (row[5] === "comprovado") {
      for (const ref of row[3]!.split("|")) {
        const match = /^(.*):(\d+)$/.exec(ref);
        assert.ok(match, `${row[0]}: evidência precisa de arquivo:linha`);
        const line = Number(match[2]);
        assert.ok(line > 0 && line <= read(match[1]!).length, `${row[0]}: linha de evidência inválida`);
      }
    }
  }
  const inventory = read("docs/migracao-legado/inventario-esquema-m09.csv").slice(1).map((l) => l.split(";")[0]!);
  assert.equal(inventory.length, 92); uniqueExact(inventory, inventory);
  const markers = data.filter((r) => r[0]!.endsWith(".*")).map((r) => r[0]!);
  uniqueExact(markers, ["atendimento.*", "atendimento_seguradora.*", "autoridades.*", "departamentos.*", "motoristas.*", "reboques.*", "veiculos.*", "veiculos_autorizados.*"]);
  const schema = read("docs/migracao-legado/esquema-esperado.csv").slice(1).map((line) => { const [table, column] = line.split(";"); return `${table}.${column}`; }).filter((id) => shared.includes(id));
  const expanded = data.flatMap((r) => r[0]!.endsWith(".*") ? [...inventory, ...schema].filter((id) => id.startsWith(r[0]!.slice(0, -1))) : [r[0]!]);
  const desired = [...expected.flat(), ...inventory, ...shared];
  assert.equal(expanded.length, 151); uniqueExact(expanded, desired);
  assert.deepEqual(expected.map((x) => x.length), [18, 10, 25]);
});

test("T-07A-02 seis colunas compartilhadas têm projeção e dono do acervo", () => {
  const markers = rows().filter((r) => r[0] === "veiculos.*" || r[0] === "veiculos_autorizados.*");
  assert.equal(markers.length, 2);
  const schema = read("docs/migracao-legado/esquema-esperado.csv").slice(1).map((l) => { const [table, column] = l.split(";"); return `${table}.${column}`; }).filter((id) => shared.includes(id));
  uniqueExact(schema, shared);
  const importer = read("src/modules/legacy-import/importers/m09.ts").join("\n");
  const owner = read("src/modules/legacy-import/importers/m08.ts").join("\n");
  for (const id of shared) { const col = id.split(".")[1]!; assert.ok(importer.includes(`row.${col}`), id); assert.ok(owner.includes(`"${col}"`), id); }
});

test("T-07A-02 rejeita troca de coluna compartilhada por duplicata", () => {
  const changed = [...shared];
  changed[0] = changed[1]!;
  assert.throws(() => uniqueExact(changed, shared), /ids duplicados/);
  assert.throws(() => assert.deepEqual([...new Set(changed)].sort(), [...shared].sort()), /Expected values/);
});

const ref = (label: string) => createHash("sha256").update(label).digest("hex");
const batchId = "00000000-0000-4000-8000-000000000001";
const secondBatchId = "00000000-0000-4000-8000-000000000002";

function readinessFixture() {
  const identity = {
    organizationRef: ref("synthetic organization"),
    snapshotSha256: ref("snapshot"),
    scopeSha256: ref("scope"),
    approvedHead: "a".repeat(40),
    extractorVersion: "extractor@1",
    transformerVersion: "transformer@1",
    dictionaryVersion: "dictionary@1",
    mappingVersion: "mapping@1",
  };
  const inventory = read("docs/migracao-legado/inventario-esquema-m09.csv").slice(1).map((line) => line.split(";")[0]!);
  const traceability = rows().flatMap(([marker, owner]) => {
    const ids = marker!.endsWith(".*") ? [...inventory, ...shared].filter((id) => id.startsWith(marker!.slice(0, -1))) : [marker!];
    return ids.map((id) => ({
      id, owner: owner!, status: "closed" as const, evidenceKey: ref("projection " + id),
      ...(shared.includes(id) ? { archiveEvidenceKey: ref("archive " + id) } : {}),
    }));
  });
  const evidence = traceability.flatMap(({ id, owner, evidenceKey, archiveEvidenceKey }) => {
    const items = [{ key: evidenceKey, itemId: id, owner, approvedHead: identity.approvedHead }];
    if (archiveEvidenceKey) items.push({ key: archiveEvidenceKey, itemId: id, owner: "B-LEG-M08", approvedHead: identity.approvedHead });
    return items;
  });
  const snapshot: LegacyReconciliationSnapshot = {
    batchId,
    tables: rows().filter(([marker]) => marker!.endsWith(".*")).map(([marker]) => ({
      sourceTable: marker!.slice(0, -2),
      sourceKeys: ["synthetic-source"], preservedKeys: ["synthetic-source"], heldKeys: [], structureOnlyKeys: [],
    })),
    money: [], fiscal: [], media: [], parity: [],
  };
  const partitions = snapshot.tables.map(({ sourceTable }) => ({
    table: sourceTable, state: "preserved", organizationRef: identity.organizationRef,
    read: 1, preserved: 1, held: 0, structureOnly: 0, unexpected: 0, live: 0,
  }));
  const rehearsals = [batchId, secondBatchId].map((id) => ({
    batchId: id, executionRef: ref(id), identity, outcomeSha256: ref("same sets and results"), partitions,
  }));
  const input = {
    identity, traceability, evidence, rehearsals, reconciliation: reconcileLegacySnapshot(snapshot),
    sampleChains: [{ batchId, originalRef: ref("original"), mapRef: ref("map"), targetRef: ref("target"), historyRef: ref("history") }],
    endToEnd: {
      batchId, callRef: ref("call"), custodyRef: ref("custody"), releaseRef: ref("release"),
      withoutReentry: true, reversalAppendOnly: true,
    },
    pending: [],
  } satisfies M09CutoverReadinessInput;
  return { input, snapshot };
}

test("T-07A-03 evidência ausente ou pendente bloqueia prontidão", () => {
  const { input } = readinessFixture();
  const [first, ...remaining] = input.traceability;
  for (const entry of [
    { ...first!, evidenceKey: undefined },
    { ...first!, evidenceKey: ref("unresolved evidence") },
    { ...first!, status: "pending" as const },
    { ...first!, evidenceKey: remaining[0]!.evidenceKey },
  ]) {
    const result = evaluateM09CutoverReadiness({ ...input, traceability: [entry, ...remaining] });
    assert.equal(result.status, "blocked");
    assert.equal(result.traceability.closed, 150);
    assert.deepEqual(result.blockerCodes, ["traceability_evidence_invalid"]);
  }
  const duplicate = [...input.evidence, { ...input.evidence[0]!, owner: "wrong-owner" }];
  const blocked = evaluateM09CutoverReadiness({ ...input, evidence: duplicate });
  assert.equal(blocked.traceability.closed, 150);
  assert.deepEqual(blocked, evaluateM09CutoverReadiness({ ...input, evidence: duplicate.reverse() }));
  const evidence = input.evidence.map((item) => ({ ...item, approvedHead: "b".repeat(40) }));
  assert.equal(evaluateM09CutoverReadiness({ ...input, evidence }).traceability.closed, 0);
});

test("07a avaliador exige conjunto exato e evidência do dono das seis compartilhadas", () => {
  const { input } = readinessFixture();
  const [first, ...remaining] = input.traceability;
  for (const traceability of [remaining, [remaining[0]!, ...remaining], [{ ...first!, id: "patio-entrada-saida-999" }, ...remaining]]) {
    assert.ok(evaluateM09CutoverReadiness({ ...input, traceability }).blockerCodes.includes("traceability_set_invalid"));
  }
  const archiveKey = input.traceability.find((item) => item.archiveEvidenceKey)!.archiveEvidenceKey;
  const evidence = input.evidence.map((item) => item.key === archiveKey ? { ...item, owner: "B-LEG-M09-01" } : item);
  const result = evaluateM09CutoverReadiness({ ...input, evidence });
  assert.equal(result.status, "blocked");
  assert.equal(result.traceability.closed, 150);
});

test("07a recibos requerem duas execuções distintas e identidade e resultado compatíveis", () => {
  const { input } = readinessFixture();
  const [first, second] = input.rehearsals;
  for (const rehearsals of [[first!], [...input.rehearsals, second!], [first!, first!],
    [first!, { ...second!, executionRef: first!.executionRef }],
    [first!, { ...second!, batchId: first!.batchId }],
    [first!, { ...second!, outcomeSha256: ref("another outcome") }],
    ...Object.entries(input.identity).map(([field, value]) => [first!, {
      ...second!, identity: { ...input.identity, [field]: "b".repeat(value.length) },
    }]),
  ]) {
    const result = evaluateM09CutoverReadiness({ ...input, rehearsals });
    assert.equal(result.status, "blocked");
    assert.equal(result.rehearsals.consistent, false);
  }
});

test("07a partição fecha por tabela, estado e organização e agrega para M14", () => {
  const { input } = readinessFixture();
  const first = input.rehearsals[0]!.partitions[0]!;
  const variants = [
    input.rehearsals[0]!.partitions.slice(1),
    [...input.rehearsals[0]!.partitions, first],
    ...[{ preserved: 0 }, { read: -1 }, { unexpected: 1 }, { organizationRef: ref("outra organização") },
      { table: "tabela_inesperada" }, { read: 2, preserved: 2 }, { table: "atendimento_seguradora", state: "live", live: 1 },
    ].map((change) => [{ ...first, ...change }, ...input.rehearsals[0]!.partitions.slice(1)]),
  ];
  for (const partitions of variants) {
    const rehearsals = input.rehearsals.map((receipt) => ({ ...receipt, partitions }));
    assert.equal(evaluateM09CutoverReadiness({ ...input, rehearsals }).status, "blocked");
  }
  const second = input.rehearsals[1]!;
  const shifted = second.partitions.map((row) => ({ ...row, state: "another_state" }));
  assert.equal(evaluateM09CutoverReadiness({ ...input, rehearsals: [input.rehearsals[0]!, { ...second, partitions: shifted }] }).status, "blocked");
});

test("G1 · A-10 atendimento fecha a partição conforme o estado", () => {
  const { input, snapshot } = readinessFixture();
  const table = "atendimento";
  const cases = [
    { label: "preservado sem alvo vivo", counts: [1, 1, 0, 0, 0], completed: [], open: ["partition_invalid"] },
    { label: "espera com aceite", counts: [1, 0, 1, 0, 0], completed: [], open: [] },
    { label: "preservado sem alvo vivo mais espera", counts: [2, 1, 1, 0, 0], completed: [], open: ["partition_invalid"] },
    { label: "alvo vivo mais espera", counts: [2, 1, 1, 0, 1], completed: ["partition_invalid"], open: [] },
    { label: "somente estrutura", counts: [1, 0, 0, 1, 0], completed: ["completed_attendance_without_history"], open: ["partition_invalid"] },
    { label: "preservado mais estrutura", counts: [2, 1, 0, 1, 0], completed: ["completed_attendance_without_history"], open: ["partition_invalid"] },
    { label: "efeito vivo preservado", counts: [1, 1, 0, 0, 1], completed: ["partition_invalid"], open: [] },
    { label: "mais efeitos vivos que preservados", counts: [1, 1, 0, 0, 2], completed: ["partition_invalid"], open: ["partition_invalid"] },
    { label: "faltam destinos", counts: [2, 1, 0, 0, 0], completed: ["partition_invalid"], open: ["partition_invalid"] },
    { label: "sobram destinos", counts: [1, 1, 1, 0, 0], completed: ["partition_invalid"], open: ["partition_invalid"] },
    { label: "contador desconhecido", counts: [1, 1, 0, 0, 0], extra: { unclassified: 1 },
      completed: ["partition_invalid"], open: ["partition_invalid"] },
    { label: "partição vazia", counts: [0, 0, 0, 0, 0], completed: [], open: [] },
  ] as const;

  for (const scenario of cases) {
    const [read, preserved, held, structureOnly, live] = scenario.counts;
    const sourceKeys = Array.from({ length: Math.max(read, preserved + held + structureOnly) },
      (_, index) => `synthetic-source-${index}`);
    const reconciliation = reconcileLegacySnapshot({
      ...snapshot,
      tables: snapshot.tables.map((row) => row.sourceTable === table ? {
        ...row,
        sourceKeys: sourceKeys.slice(0, read),
        preservedKeys: sourceKeys.slice(0, preserved),
        heldKeys: sourceKeys.slice(preserved, preserved + held),
        structureOnlyKeys: sourceKeys.slice(preserved + held, preserved + held + structureOnly),
      } : row),
    });

    for (const state of ["completed", "open"] as const) {
      const rehearsals = input.rehearsals.map((receipt) => ({
        ...receipt,
        partitions: receipt.partitions.map((row) => row.table === table
          ? { ...row, state, read, preserved, held, structureOnly, live, ...("extra" in scenario ? scenario.extra : {}) }
          : row),
      }));
      const pending = Array.from({ length: held }, (_, index) => ({
        key: ref(`held ${index}`), table, state, category: "other" as const,
        acceptanceRef: ref("written approval"), disposition: "accepted" as const,
      }));
      const result = evaluateM09CutoverReadiness({ ...input, rehearsals, reconciliation, pending });
      const expected = scenario[state];
      const label = `${state}: ${scenario.label}`;
      assert.equal(result.status, expected.length === 0 ? "ready" : "blocked", label);
      for (const blocker of expected) assert.ok(result.blockerCodes.includes(blocker), label);

      if (state === "open" && held > 0 && expected.length === 0) {
        const unapprovedWait = evaluateM09CutoverReadiness({ ...input, rehearsals, reconciliation, pending: [] });
        assert.equal(unapprovedWait.status, "blocked", label);
        assert.ok(unapprovedWait.blockerCodes.includes("pending_issues_blocking"), label);
      }

      if (expected.some((blocker) => blocker === "completed_attendance_without_history")) {
        const invalidRehearsals = rehearsals.map((receipt) => {
          const attendance = receipt.partitions.find((row) => row.table === table)!;
          return {
            ...receipt,
            partitions: [
              { ...attendance, read: 1, preserved: 1, held: 0, structureOnly: 0 },
              ...receipt.partitions.map((row) => row.table === "veiculos" ? { ...row, unexpected: 1 } : row),
            ],
          };
        });
        const invalidInput = { ...input, rehearsals: invalidRehearsals, reconciliation, pending };
        const invalidResult = evaluateM09CutoverReadiness(invalidInput);
        assert.ok(invalidResult.blockerCodes.includes("completed_attendance_without_history"), label);
        assert.deepEqual(invalidResult, evaluateM09CutoverReadiness({
          ...invalidInput,
          rehearsals: invalidRehearsals.map((run) => ({ ...run, partitions: [...run.partitions].reverse() })),
        }), label);
      }
    }
  }
});

const readinessFamilies = rows().flatMap(([id]) => id!.endsWith(".*") ? [id!.slice(0, -2)] : []);

for (const table of readinessFamilies) {
  test("G2 · A-10 fecha destinos históricos para " + table, async (t) => {
    const { input, snapshot } = readinessFixture();
    const cases = [
      { label: "só preservado", read: 1, preserved: 1, held: 0, structureOnly: 0, expected: "ready" },
      { label: "só espera", read: 1, preserved: 0, held: 1, structureOnly: 0, expected: "ready" },
      { label: "soma que não bate", read: 2, preserved: 1, held: 0, structureOnly: 0, expected: "blocked" },
      { label: "só estrutura", read: 1, preserved: 0, held: 0, structureOnly: 1, expected: "blocked" },
    ] as const;
    const state = "preserved";
    const keys = ["synthetic-source", "synthetic-extra"];

    for (const { label, expected, ...counts } of cases) {
      await t.test(label, () => {
        const { read, preserved, held, structureOnly } = counts;
        const reconciliation = reconcileLegacySnapshot({
          ...snapshot,
          tables: snapshot.tables.map((row) => row.sourceTable === table ? {
            ...row,
            sourceKeys: keys.slice(0, read),
            preservedKeys: keys.slice(0, preserved),
            heldKeys: keys.slice(preserved, preserved + held),
            structureOnlyKeys: keys.slice(preserved + held, preserved + held + structureOnly),
          } : row),
        });
        if (label !== "soma que não bate") assert.equal(reconciliation.status, "ready");
        const rehearsals = input.rehearsals.map((receipt) => ({
          ...receipt,
          partitions: receipt.partitions.map((row) => row.table === table ? { ...row, ...counts } : row),
        }));
        const pending = held === 0 ? [] : [{
          key: ref("held " + table), table, state, category: "other" as const,
          acceptanceRef: ref("written approval"), disposition: "accepted" as const,
        }];
        const result = evaluateM09CutoverReadiness({ ...input, rehearsals, reconciliation, pending });
        assert.equal(result.status, expected);
        if (expected === "blocked") assert.ok(result.blockerCodes.includes("partition_invalid"));
        else assert.deepEqual(result.blockerCodes, []);
      });
    }
  });
}

test("G2 · A-10 família desconhecida bloqueia a partição", () => {
  const { input } = readinessFixture();
  const rehearsals = input.rehearsals.map((receipt) => ({
    ...receipt,
    partitions: receipt.partitions.map((row, index) => index === 0 ? { ...row, table: "tabela_inesperada" } : row),
  }));
  const result = evaluateM09CutoverReadiness({ ...input, rehearsals });
  assert.equal(result.status, "blocked");
  assert.ok(result.blockerCodes.includes("partition_invalid"));
});

test("07a preserva bloqueios M14 de dinheiro, fiscal, mídia e dado sem destino", () => {
  const { input, snapshot } = readinessFixture();
  const amounts = { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" };
  const money = [{ settlementKey: "synthetic", recordClass: "real", group: { process: "p", account: "a", month: "2026-12", beneficiary: "b" },
    source: { ...amounts, paidCents: "1" }, target: amounts }];
  const cases = [
    { money },
    { fiscal: [{ documentKey: "synthetic", type: "nfse", series: "a", status: "issued", sourceCount: 1, targetCount: 0 }] },
    { media: [{ referenceKey: "synthetic", objectPresent: false, requiredForCutover: true }] },
    { tables: snapshot.tables.map((row) => ({ ...row, preservedKeys: ["unexpected"] })) },
    { batchId: "00000000-0000-4000-8000-000000000003" },
  ];
  for (const delta of cases) {
    const reconciliation = reconcileLegacySnapshot({ ...snapshot, ...delta });
    assert.ok(evaluateM09CutoverReadiness({ ...input, reconciliation }).blockerCodes.includes("reconciliation_invalid"));
  }
  const reconciliation = reconcileLegacySnapshot({ ...snapshot, money,
    moneyExplanations: [{ field: "paid", originalDifferenceCents: "1", justification: "synthetic approval", acceptedBy: "synthetic actor" }],
  });
  assert.equal(reconciliation.status, "ready");
  assert.equal(evaluateM09CutoverReadiness({ ...input, reconciliation }).status, "ready");
});

test("07a amostra e ponta a ponta exigem a cadeia completa da mesma execução", () => {
  const { input } = readinessFixture();
  const [sample] = input.sampleChains;
  for (const change of [{ sampleChains: [] }, { sampleChains: [sample!, sample!] },
    ...(["originalRef", "mapRef", "targetRef", "historyRef", "batchId"] as const)
      .map((key) => ({ sampleChains: [{ ...sample!, [key]: "" }] })),
    { endToEnd: undefined },
    ...(["callRef", "custodyRef", "releaseRef", "batchId"] as const).map((key) => ({ endToEnd: { ...input.endToEnd, [key]: "" } })),
    { endToEnd: { ...input.endToEnd, batchId: secondBatchId } },
    { endToEnd: { ...input.endToEnd, withoutReentry: false } },
    { endToEnd: { ...input.endToEnd, reversalAppendOnly: false } },
  ]) assert.equal(evaluateM09CutoverReadiness({ ...input, ...change }).status, "blocked");
});

test("07a D-M14-11 só admite pendência não crítica com aceite escrito", () => {
  const { input, snapshot } = readinessFixture();
  const [table, ...otherTables] = snapshot.tables;
  const reconciliation = reconcileLegacySnapshot({
    ...snapshot, tables: [{ ...table!, preservedKeys: [], heldKeys: table!.sourceKeys }, ...otherTables],
  });
  const rehearsals = input.rehearsals.map((receipt) => ({
    ...receipt, partitions: receipt.partitions.map((row) => row.table === table!.sourceTable ? { ...row, preserved: 0, held: 1 } : row),
  }));
  const withHeld = { ...input, rehearsals, reconciliation };
  const accepted = {
    key: ref("held"), table: table!.sourceTable, state: rehearsals[0]!.partitions[0]!.state,
    category: "other" as const, acceptanceRef: ref("written approval"), disposition: "accepted" as const,
  };
  assert.equal(evaluateM09CutoverReadiness({ ...withHeld, pending: [accepted] }).status, "ready");
  for (const pending of [[], [accepted, accepted], [{ ...accepted, acceptanceRef: undefined }],
    [{ ...accepted, state: "unknown" }], [{ ...accepted, disposition: "blocking" as const }],
    ...(["money", "fiscal", "media"] as const).map((category) => [{ ...accepted, category }]),
  ]) assert.ok(evaluateM09CutoverReadiness({ ...withHeld, pending }).blockerCodes.includes("pending_issues_blocking"));
});

test("T-07B-07: o recibo M09 exige o hash do conteúdo reconciliado pelo M14", () => {
  const { input } = readinessFixture();
  const original = input.reconciliation;
  assert.equal(evaluateM09CutoverReadiness(input).status, "ready");
  const changedReports = [
    ["hash trocado", { ...original, integritySha256: ref("hash de outro conteúdo") }],
    ["mídia alterada", { ...original, media: { ...original.media, objects: original.media.objects + 1 } }],
  ] as const;
  for (const [label, reconciliation] of changedReports) {
    const result = evaluateM09CutoverReadiness({ ...input, reconciliation });
    assert.equal(result.status, "blocked", label);
    assert.deepEqual(result.blockerCodes, ["reconciliation_invalid"], label);
  }
});

test("T-07B-07: relatório com tabela fora dos dois ensaios bloqueia a prontidão", () => {
  const { input, snapshot } = readinessFixture();
  assert.equal(evaluateM09CutoverReadiness(input).status, "ready");
  const reconciliation = reconcileLegacySnapshot({
    ...snapshot,
    tables: [...snapshot.tables, { ...snapshot.tables[0]!, sourceTable: "tabela_inesperada" }],
  });
  assert.equal(reconciliation.status, "ready");

  const result = evaluateM09CutoverReadiness({ ...input, reconciliation });
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.blockerCodes, ["reconciliation_invalid"]);
});

test("T-07A-06 recibo de prontidão contém somente a allowlist", () => {
  const { input, snapshot } = readinessFixture();
  const contaminatedSample = { ...input.sampleChains[0]!, storageKey: "private/bucket", cpf: "CPF-SINTETICO" };
  const contaminated = { ...input, sampleChains: [contaminatedSample], tenant_id: "organization-id", token: "private-token" };
  const result = evaluateM09CutoverReadiness(contaminated);
  assert.deepEqual(result, {
    version: "m09_cutover_readiness@1", status: "ready", traceability: { total: 151, closed: 151 },
    rehearsals: { total: 2, consistent: true }, reconciliationSha256: result.reconciliationSha256,
    sampleChainsClosed: 1, endToEndClosed: true, blockerCodes: [], integritySha256: result.integritySha256,
  });
  assert.match(result.reconciliationSha256, /^[a-f0-9]{64}$/);
  assert.match(result.integritySha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(result, evaluateM09CutoverReadiness({
    ...input, traceability: [...input.traceability].reverse(), evidence: [...input.evidence].reverse(),
    rehearsals: [...input.rehearsals].reverse().map((run) => ({ ...run, partitions: [...run.partitions].reverse() })),
  }));
  const repeatedReport = reconcileLegacySnapshot({ ...snapshot, batchId: secondBatchId });
  assert.notEqual(repeatedReport.integritySha256, input.reconciliation.integritySha256);
  assert.deepEqual(result, evaluateM09CutoverReadiness({
    ...input, reconciliation: repeatedReport,
    sampleChains: input.sampleChains.map((chain) => ({ ...chain, batchId: secondBatchId })),
    endToEnd: { ...input.endToEnd, batchId: secondBatchId },
  }));
  const blocked = { ...contaminated, sampleChains: [], endToEnd: undefined, traceability: [], rehearsals: [] };
  const blockedResult = evaluateM09CutoverReadiness(blocked);
  assert.deepEqual(blockedResult.blockerCodes, [...blockedResult.blockerCodes].sort());
  assert.deepEqual(blockedResult, evaluateM09CutoverReadiness(blocked));
  const text = JSON.stringify([result, blockedResult]);
  for (const secret of ["private/bucket", "CPF-SINTETICO", "organization-id", "private-token", snapshot.batchId, input.identity.organizationRef]) {
    assert.ok(!text.includes(secret), secret);
  }
});

test("A-11 cadeia de amostras não pode exceder os destinos preservados da carga", () => {
  const { input, snapshot } = readinessFixture();
  const reconciliation = reconcileLegacySnapshot({
    ...snapshot,
    tables: snapshot.tables.map(row => ({ ...row, sourceKeys: [], preservedKeys: [], heldKeys: [], structureOnlyKeys: [] })),
  });
  const rehearsals = input.rehearsals.map(run => ({
    ...run,
    partitions: run.partitions.map(row => ({ ...row, read: 0, preserved: 0, held: 0, structureOnly: 0, live: 0 })),
  }));
  const result = evaluateM09CutoverReadiness({ ...input, reconciliation, rehearsals });
  assert.equal(result.status, "blocked");
  assert.ok(result.blockerCodes.includes("sample_chains_invalid"));
  assert.equal(result.sampleChainsClosed, 0);
});
