import assert from "node:assert/strict";
import test from "node:test";

import {
  rollbackApprovalsStand, rollbackStampAllowed, type RollbackActor,
} from "../src/modules/legacy-import/rollback-authority.js";

import { availableRollbackActions, type RollbackPending } from "../src/modules/legacy-import/rollback-read-model.js";

const nobody: RollbackActor = { platformOperator: false, finance: false, groupManager: false, identityId: null };
const people: Record<string, RollbackActor> = {
  platform: { ...nobody, platformOperator: true, identityId: "p1" },
  platformManager: { ...nobody, groupManager: true, finance: true, identityId: "p1" },
  manager: { ...nobody, groupManager: true, identityId: "p2" },
  managerFinance: { ...nobody, groupManager: true, finance: true, identityId: "p2" },
  unknownManager: { ...nobody, groupManager: true },
  finance: { ...nobody, finance: true, identityId: "p3" },
  revoked: { ...nobody, identityId: "p4" },
};
const read = async (userId: string) => people[userId] ?? nobody;
const row = (event_type: string, actor_user_id: string) => ({ event_type, actor_user_id });
const signed = (platform: string, group: string, finance?: string) => [
  row("REQUESTED", platform), row("PLATFORM_APPROVED", platform), row("GROUP_APPROVED", group),
  ...(finance ? [row("FINANCE_APPROVED", finance)] : []),
];

test("a volta exige Plataforma e Gestor do grupo vigentes, de pessoas distintas", async () => {
  assert.equal(await rollbackApprovalsStand(signed("platform", "manager"), false, read), true);
  assert.equal(await rollbackApprovalsStand(signed("revoked", "manager"), false, read), false);
  assert.equal(await rollbackApprovalsStand(signed("platform", "revoked"), false, read), false);
  assert.equal(await rollbackApprovalsStand(signed("platform", "platformManager"), false, read), false);
  assert.equal(await rollbackApprovalsStand(signed("platform", "unknownManager"), false, read), false);
  assert.equal(await rollbackApprovalsStand([row("PLATFORM_APPROVED", "platform")], false, read), false);
  assert.equal(await rollbackApprovalsStand([], false, read), false);
});

test("o Financeiro é obrigatório com dinheiro e pode ser o próprio gestor com o papel", async () => {
  assert.equal(await rollbackApprovalsStand(signed("platform", "manager"), true, read), false);
  assert.equal(await rollbackApprovalsStand(signed("platform", "manager", "finance"), true, read), true);
  assert.equal(await rollbackApprovalsStand(signed("platform", "managerFinance", "managerFinance"), true, read), true);
  assert.equal(await rollbackApprovalsStand(signed("platform", "manager", "manager"), true, read), false);
  assert.equal(await rollbackApprovalsStand(signed("platform", "manager", "platformManager"), true, read), false);
});

test("carimbo financeiro revogado derruba a aprovação até ser renovado", async () => {
  const stale = signed("platform", "manager", "revoked");
  assert.equal(await rollbackApprovalsStand(stale, false, read), false);
  assert.equal(await rollbackApprovalsStand([...stale, row("FINANCE_APPROVED", "finance")], true, read), true);
});

test("cada carimbo confere a alçada de quem assina e os anteriores", async () => {
  const requested = [row("REQUESTED", "platform")];
  assert.equal(await rollbackStampAllowed("PLATFORM_APPROVED", "platform", requested, read), true);
  assert.equal(await rollbackStampAllowed("PLATFORM_APPROVED", "manager", requested, read), false);
  const platform = [...requested, row("PLATFORM_APPROVED", "platform")];
  assert.equal(await rollbackStampAllowed("GROUP_APPROVED", "manager", platform, read), true);
  assert.equal(await rollbackStampAllowed("GROUP_APPROVED", "finance", platform, read), false);
  assert.equal(await rollbackStampAllowed("GROUP_APPROVED", "platformManager", platform, read), false);
  const revoked = [...requested, row("PLATFORM_APPROVED", "revoked")];
  assert.equal(await rollbackStampAllowed("GROUP_APPROVED", "manager", revoked, read), false);
  const group = [...platform, row("GROUP_APPROVED", "manager")];
  assert.equal(await rollbackStampAllowed("FINANCE_APPROVED", "finance", group, read), true);
  assert.equal(await rollbackStampAllowed("FINANCE_APPROVED", "manager", group, read), false);
});

test("a tela só recebe os atos da etapa e da alçada de quem consulta", () => {
  const offered = (phase: "BEFORE_OPEN" | "AFTER_OPEN", status: string, who: string, pending: RollbackPending | null = null, captured = 0, confirmed = 0) =>
    availableRollbackActions({ phase, status, captured, confirmed } as never, people[who]!, pending);
  const steps: [("BEFORE_OPEN" | "AFTER_OPEN"), string, string, string][] = [
    ["BEFORE_OPEN", "NOT_REQUESTED", "platform", "REQUEST"],
    ["BEFORE_OPEN", "REQUESTED", "platform", "APPROVE_PLATFORM"],
    ["BEFORE_OPEN", "PLATFORM_APPROVED", "manager", "APPROVE_GROUP"],
    ["BEFORE_OPEN", "GROUP_APPROVED", "finance", "APPROVE_FINANCE"],
    ["BEFORE_OPEN", "PREOPEN_READY", "platform", "EXECUTE_BEFORE_OPEN"],
    ["BEFORE_OPEN", "PREOPEN_EXECUTED", "manager", "AUTHORIZE_REOPEN"],
    ["BEFORE_OPEN", "LEGACY_REOPEN_AUTHORIZED", "platform", "CONFIRM_REOPEN"],
    ["BEFORE_OPEN", "LEGACY_REOPEN_CONFIRMED", "platform", "FINALIZE_BEFORE_OPEN"],
    ["AFTER_OPEN", "GROUP_APPROVED", "platform", "FREEZE"],
    ["AFTER_OPEN", "FINANCE_APPROVED", "platform", "FREEZE"],
    ["AFTER_OPEN", "WRITES_FROZEN", "platform", "CAPTURE"],
    ["AFTER_OPEN", "EVENTS_CAPTURED", "platform", "FINALIZE_AFTER_OPEN"],
  ];
  for (const [phase, status, who, action] of steps) {
    assert.deepEqual(offered(phase, status, who), [action], status);
    for (const other of ["platform", "manager", "finance"].filter((name) => name !== who)) {
      assert.ok(!offered(phase, status, other).includes(action as never), `${status} ${other}`);
    }
    assert.deepEqual(offered(phase, status, "revoked"), []);
  }
  assert.deepEqual(offered("AFTER_OPEN", "REENTRY_CONFIRMED", "platform", null, 2, 1), ["CONFIRM_DESTINATION"]);
  assert.deepEqual(offered("AFTER_OPEN", "REENTRY_CONFIRMED", "platform", null, 2, 2), ["FINALIZE_AFTER_OPEN"]);
  assert.deepEqual(offered("AFTER_OPEN", "WRITES_FROZEN", "finance"), []);
  assert.deepEqual(offered("AFTER_OPEN", "WRITES_FROZEN", "finance", "legacy_rollback_finance_pending"), ["APPROVE_FINANCE"]);
  for (const phase of ["BEFORE_OPEN", "AFTER_OPEN"] as const) assert.deepEqual(offered(phase, "FINALIZED", "platform"), []);
});
