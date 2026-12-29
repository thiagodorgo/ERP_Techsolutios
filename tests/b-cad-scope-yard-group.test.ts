import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  USER_ACCESS_SCOPE_TYPES,
  canGrantUserAccessScopes,
  resolveUserAccessScope,
  scopeFromPersistedRows,
  toPersistedScopeRow,
  type EffectiveUserAccessScope,
  type PersistedUserAccessScope,
} from "../src/modules/core-saas/access-scope/user-access-scope.js";

// F8 (B-CADASTROS-COMPLETOS) — provas em MEMÓRIA das guardas puras do tipo YARD_GROUP:
// a linha do grupo não vira pátio (quem dá os pátios são as linhas derivadas do leitor canônico),
// e só a empresa inteira concede grupo. Sem banco; o leitor canônico e a validação de existência
// do grupo são provados no arquivo -db (GitHub).

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const orgWide = (): EffectiveUserAccessScope => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
const restrictedTo = (yardIds: readonly string[]): EffectiveUserAccessScope =>
  resolveUserAccessScope(yardIds.map((yardId) => ({ type: "YARD", resourceId: yardId })));

test("YARD_GROUP está no catálogo de tipos e `toPersistedScopeRow` grava só a coluna do grupo", () => {
  assert.ok((USER_ACCESS_SCOPE_TYPES as readonly string[]).includes("YARD_GROUP"));
  const groupId = randomUUID();
  assert.deepEqual(toPersistedScopeRow({ scopeType: "YARD_GROUP", resourceId: groupId }), {
    scope_type: "YARD_GROUP",
    branch_id: null,
    yard_id: null,
    team_id: null,
    jurisdiction_profile_id: null,
    yard_group_id: groupId,
  });
});

test("scopeFromPersistedRows: a linha do grupo não vira pátio e não lança", () => {
  const groupId = randomUUID();
  const yardId = randomUUID();
  const rows: readonly PersistedUserAccessScope[] = [
    { scope_type: "YARD_GROUP", yard_group_id: groupId },
    { scope_type: "YARD", yard_id: yardId }, // a linha derivada (do leitor canônico) é quem dá o pátio
  ];
  const scope = scopeFromPersistedRows(rows);
  assert.equal(scope.organizationWide, false);
  assert.equal(scope.yardIds.size, 1);
  assert.ok(scope.yardIds.has(yardId));
  // só a linha do grupo: nada de pátio.
  const alone = scopeFromPersistedRows([{ scope_type: "YARD_GROUP", yard_group_id: groupId }]);
  assert.equal(alone.yardIds.size, 0);
  assert.equal(alone.organizationWide, false);
});

test("resolveUserAccessScope não inventa pátio para YARD_GROUP", () => {
  const scope = resolveUserAccessScope([{ type: "YARD_GROUP", resourceId: randomUUID() }]);
  assert.equal(scope.yardIds.size, 0);
  assert.equal(scope.branchIds.size, 0);
});

test("quem concede grupo precisa alcançar o grupo inteiro: só a empresa inteira concede", () => {
  const groupId = randomUUID();
  const a = randomUUID();
  const b = randomUUID();
  // Restrito que por acaso alcança TODOS os pátios atuais do grupo continua sem poder dar o grupo:
  // ele nunca alcança o grupo inteiro, porque o grupo cresce com pátios futuros.
  assert.equal(canGrantUserAccessScopes(restrictedTo([a, b]), [{ scopeType: "YARD_GROUP", resourceId: groupId }]), false);
  // A empresa inteira concede.
  assert.equal(canGrantUserAccessScopes(orgWide(), [{ scopeType: "YARD_GROUP", resourceId: groupId }]), true);
  // Pátio continua seguindo a régua de sempre (alcance exato), como controle.
  assert.equal(canGrantUserAccessScopes(restrictedTo([a]), [{ scopeType: "YARD", resourceId: a }]), true);
  assert.equal(canGrantUserAccessScopes(restrictedTo([a]), [{ scopeType: "YARD", resourceId: b }]), false);
});