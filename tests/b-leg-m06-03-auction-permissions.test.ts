import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const AUCTION_SCREEN = "screen:patios.auctions";
const PROCESS_ID = "00000000-0000-4000-8000-000000000001";

function permissionsOf(role: keyof typeof ROLE_PERMISSIONS): readonly string[] {
  return ROLE_PERMISSIONS[role];
}

test("B-LEG-M06-03 · matriz categoria × ação × tela segue a decisão D2", () => {
  const expected = {
    legacy_consultation: [false, false, false, false, false],
    legacy_management_consultation: [false, false, false, false, false],
    legacy_yard_operator: [true, true, false, false, false],
    legacy_release_operator: [true, true, true, false, false],
    legacy_yard_supervisor: [true, true, true, true, false],
    legacy_unit_manager: [true, true, true, true, false],
    legacy_unit_authority_manager: [true, true, true, true, false],
    legacy_finance: [false, false, false, false, false],
    tenant_admin: [true, true, true, true, true],
  } as const;

  for (const [role, actionFlags] of Object.entries(expected)) {
    const permissions = permissionsOf(role as keyof typeof ROLE_PERMISSIONS);
    assert.equal(permissions.includes(AUCTION_SCREEN), true, `${role} deve ter a tela classificada`);
    assert.deepEqual(
      [
        permissions.includes("auction:manage"),
        permissions.includes("auction:record_result"),
        permissions.includes("auction:pickup"),
        permissions.includes("auction:reclaim"),
        permissions.includes("auction:integration_manage"),
      ],
      actionFlags,
      role,
    );
  }

  for (const permission of ["auction:manage", "auction:record_result", "auction:pickup", "auction:reclaim"] as const) {
    assert.equal(permissionsOf("manager").includes(permission), true, `manager: ${permission}`);
    assert.equal(permissionsOf("operator").includes(permission), false, `operator: ${permission}`);
  }
  assert.equal(permissionsOf("manager").includes("auction:integration_manage"), false);
});

test("B-LEG-M06-03 · rota direta exige ação específica e a tela classificada", async () => {
  await withApp(async (baseUrl) => {
    const cases = [
      {
        name: "montar leilão sem auction:manage",
        path: `/api/v1/impound-processes/${PROCESS_ID}/auction/eligibility`,
        permissions: ["impound:transition", AUCTION_SCREEN],
      },
      {
        name: "registrar resultado sem auction:record_result",
        path: `/api/v1/impound-processes/${PROCESS_ID}/auction/sale`,
        permissions: ["impound:transition", AUCTION_SCREEN],
      },
      {
        name: "retirar quitado sem auction:reclaim",
        path: `/api/v1/impound-processes/${PROCESS_ID}/auction/withdraw-settled`,
        permissions: ["impound:transition", AUCTION_SCREEN],
      },
    ] as const;

    for (const item of cases) {
      const response = await call(baseUrl, item.path, item.permissions, "/patios/leiloes");
      assert.deepEqual(
        { status: response.status, reason: response.reason },
        { status: 403, reason: "permission_required" },
        item.name,
      );
    }

    const withoutScreenPath = await call(
      baseUrl,
      `/api/v1/impound-processes/${PROCESS_ID}/auction/eligibility`,
      ["impound:transition", "auction:manage", AUCTION_SCREEN],
    );
    assert.deepEqual(
      { status: withoutScreenPath.status, reason: withoutScreenPath.reason },
      { status: 403, reason: "screen_permission_required" },
    );

    const authorizedGate = await call(
      baseUrl,
      `/api/v1/impound-processes/${PROCESS_ID}/auction/eligibility`,
      ["impound:transition", "auction:manage", AUCTION_SCREEN],
      "/patios/leiloes",
    );
    assert.notEqual(authorizedGate.status, 403, "ação + transição + tela devem alcançar o serviço");
  });
});

test("B-LEG-M06-03 · gates do painel refletem as ações que o backend exige", () => {
  const source = readFileSync(
    new URL("../frontend/src/modules/patios/auction/components/AuctionPanel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /const canManage = can\("auction:manage"\) && canTransition;/);
  assert.match(source, /const canRecordResult = can\("auction:record_result"\) && canTransition;/);
  assert.match(source, /const canReclaim = can\("auction:reclaim"\) && canTransition;/);
  assert.match(source, /const canAppraise = can\("auction:appraise"\) && canTransition;/);
});

test("B-LEG-M06-03 · migração é transacional e provisiona catálogo e perfis sem ampliar integração", () => {
  const sql = readFileSync(
    new URL("../prisma/migrations/20261202000000_add_auction_action_permissions/migration.sql", import.meta.url),
    "utf8",
  );
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  for (const permission of ["auction:manage", "auction:record_result", "auction:pickup", "auction:integration_manage"]) {
    assert.match(sql, new RegExp(`'${permission}'`));
  }
  assert.match(sql, /r\.key = 'manager'[\s\S]+?'auction:manage'[\s\S]+?'auction:record_result'[\s\S]+?'auction:pickup'/);
  assert.doesNotMatch(sql, /r\.key = 'manager'[\s\S]+?auction:integration_manage[\s\S]+?ON CONFLICT/);
  assert.match(sql, /\('legacy_yard_operator', 'auction:record_result'\)/);
  assert.match(sql, /\('legacy_release_operator', 'auction:pickup'\)/);
  assert.match(sql, /\('legacy_yard_supervisor', 'auction:reclaim'\)/);
});

async function withApp(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await callback(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function call(baseUrl: string, path: string, permissions: readonly string[], screenPath?: string) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-tenant-id": randomUUID(),
      "x-user-id": randomUUID(),
      "x-role": "legacy_yard_operator",
      "x-permissions": permissions.join(","),
      ...(screenPath ? { "x-screen-path": screenPath } : {}),
    },
    body: "{}",
  });
  const body = await response.json() as { error?: { reason?: string } };
  return { status: response.status, reason: body.error?.reason };
}
