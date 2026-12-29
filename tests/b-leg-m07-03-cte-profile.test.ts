import assert from "node:assert/strict";
import test from "node:test";
import {
  createCteProfileDraftInTx,
  type CteProfileDraft,
  type CteProfileDraftWriter,
} from "../src/modules/fiscal/cte-profile.js";

const actor = { tenantId: "org-from-server", userId: "user-from-server" };
const now = new Date("2026-12-28T13:00:00Z");
const input = {
  model: 57,
  uf: "SP",
  cfop: "9999",
  nature: " Operação sintética ",
  series: "007",
  environment: "HOMOLOGATION",
  sourceRef: "fixtures/cte-synthetic.txt:12",
  tenantId: "ignored-organization",
  issuerSettingId: "ignored-issuer",
  credential_secret_ref: "ignored-secret",
  status: "ACTIVE",
};

test("T-Y3-PERFIL-1 normaliza, registra a origem e preserva a versão anterior", async () => {
  const rows: CteProfileDraft[] = [];
  const writer: CteProfileDraftWriter = {
    async resolveIssuerSettingId(tenantId, at) {
      assert.equal(tenantId, actor.tenantId);
      assert.equal(at, now);
      return "issuer-from-server";
    },
    async latestVersion(tenantId) {
      assert.equal(tenantId, actor.tenantId);
      return rows.at(-1)?.version ?? 0;
    },
    async insert(draft) {
      rows.push({ ...draft, id: `draft-${draft.version}` });
      return rows.at(-1)!;
    },
  };

  const first = await createCteProfileDraftInTx(writer, actor, { ...input, uf: " sp " }, now);
  assert.deepEqual(first, {
    id: "draft-1",
    tenantId: actor.tenantId,
    issuerSettingId: "issuer-from-server",
    version: 1,
    status: "DRAFT",
    model: 57,
    uf: "SP",
    cfop: "9999",
    nature: "Operação sintética",
    series: "007",
    environment: "HOMOLOGATION",
    sourceRef: "fixtures/cte-synthetic.txt:12",
    createdBy: actor.userId,
    createdAt: now,
  });

  for (const sourceRef of [undefined, "fixtures/cte-synthetic.txt", "fixtures/cte-synthetic.txt:0"]) {
    await assert.rejects(
      createCteProfileDraftInTx(writer, actor, { ...input, uf: " sp ", sourceRef }, now),
      { reason: "cte_profile_source_ref_required" },
    );
  }
  await assert.rejects(
    createCteProfileDraftInTx(writer, actor, { ...input, uf: " sp ", model: 67 }, now),
    { reason: "cte_profile_model_invalid" },
  );

  const second = await createCteProfileDraftInTx(writer, actor, {
    ...input, uf: " sp ", nature: "Correção sintética", sourceRef: "fixtures/cte-synthetic.txt:13",
  }, now);
  assert.deepEqual(rows, [first, { ...first, id: "draft-2", version: 2,
    nature: "Correção sintética", sourceRef: "fixtures/cte-synthetic.txt:13" }]);
  assert.equal(second, rows[1]);
});
