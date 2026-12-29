import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { Prisma } from "@prisma/client";

import { prisma } from "../src/database/prisma.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { findOpenImpoundByIdentityTx } from "../src/modules/legacy-archive/legacy-archive-promotion.repository.js";

after(() => prisma.$disconnect());

type PassageFields = Pick<Prisma.ImpoundProcessUncheckedCreateInput,
  "yard_id" | "vehicle_plate" | "vehicle_chassis" | "status" | "voided_at">;

async function seedFixture(tx: Prisma.TransactionClient) {
  const tenantId = randomUUID();
  await setTenantRlsContext(tx, tenantId);
  await tx.tenant.create({ data: { id: tenantId, name: "Inclusão sintética", slug: `inclusao-${tenantId}` } });
  const profile = await tx.jurisdictionProfile.create({
    data: { tenant_id: tenantId, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT" },
  });
  const targetYard = await tx.yard.create({
    data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio de destino", address: "Endereço sintético" },
  });
  const otherYard = await tx.yard.create({
    data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Outro pátio", address: "Endereço sintético" },
  });

  function seedPassage(fields: PassageFields) {
    return tx.impoundProcess.create({
      data: {
        tenant_id: tenantId,
        profile_id: profile.id,
        origin_authority: "Órgão sintético",
        owner_name: "Proprietário sintético",
        driver_name: "Condutor sintético",
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [],
        ...fields,
      },
      select: { id: true },
    });
  }

  return { tenantId, profile, targetYard, otherYard, seedPassage };
}

async function withFixture(check: (tx: Prisma.TransactionClient, fixture: Awaited<ReturnType<typeof seedFixture>>) => Promise<void>) {
  const rollback = new Error("reverter fixture de identidade");
  await assert.rejects(prisma.$transaction(async (tx) => {
    await check(tx, await seedFixture(tx));
    throw rollback;
  }), (error: unknown) => error === rollback);
}

test("T-17 identidade: placa equivalente em outro pátio prevalece e a referência omite dados pessoais", async () => {
  await withFixture(async (tx, { tenantId, profile, targetYard, otherYard, seedPassage }) => {
    await seedPassage({
      yard_id: targetYard.id, vehicle_plate: "DEF-5678", vehicle_chassis: "9bw-123", status: "RECEPTION",
    });
    const match = await seedPassage({
      yard_id: otherYard.id, vehicle_plate: "abc-1d23", vehicle_chassis: "9BW456", status: "ACTIVE_CUSTODY",
    });

    const result = await findOpenImpoundByIdentityTx(tx, tenantId, { plateKey: "ABC1D23", chassisKey: "9BW123" });
    assert.deepEqual(result, {
      processId: match.id, yardId: otherYard.id, profileId: profile.id, status: "ACTIVE_CUSTODY", enteredAt: null,
    });
    assert.equal(await findOpenImpoundByIdentityTx(tx, tenantId, { plateKey: "XYZ0000", chassisKey: "9BW123" }), null);
  });
});

test("T-17 identidade: sem placa consulta o chassi normalizado", async () => {
  await withFixture(async (tx, { tenantId, profile, otherYard, seedPassage }) => {
    const match = await seedPassage({
      yard_id: otherYard.id, vehicle_plate: null, vehicle_chassis: "9bw ab-123", status: "RECEPTION",
    });

    assert.deepEqual(await findOpenImpoundByIdentityTx(tx, tenantId, { chassisKey: "9BWAB123" }), {
      processId: match.id, yardId: otherYard.id, profileId: profile.id, status: "RECEPTION", enteredAt: null,
    });
  });
});

test("T-17 identidade: ignora passagem encerrada, cancelada e anulada", async () => {
  await withFixture(async (tx, { tenantId, otherYard, seedPassage }) => {
    await seedPassage({ yard_id: otherYard.id, vehicle_plate: "END-1234", status: "CLOSED" });
    await seedPassage({ yard_id: otherYard.id, vehicle_plate: "CAN-1234", status: "CANCELLED" });
    await seedPassage({
      yard_id: otherYard.id, vehicle_plate: "ANU-1234", status: "ACTIVE_CUSTODY", voided_at: new Date(),
    });

    assert.equal(await findOpenImpoundByIdentityTx(tx, tenantId, { plateKey: "END1234" }), null);
    assert.equal(await findOpenImpoundByIdentityTx(tx, tenantId, { plateKey: "CAN1234" }), null);
    assert.equal(await findOpenImpoundByIdentityTx(tx, tenantId, { plateKey: "ANU1234" }), null);
  });
});

test("T-17 identidade: identidade sem par e identidade vazia retornam nulo", async () => {
  await withFixture(async (tx, { tenantId, targetYard, seedPassage }) => {
    await seedPassage({ yard_id: targetYard.id, vehicle_plate: "ABC-1234", status: "RECEPTION" });

    assert.equal(await findOpenImpoundByIdentityTx(tx, tenantId, { chassisKey: "9BW999" }), null);
    assert.equal(await findOpenImpoundByIdentityTx(tx, tenantId, {}), null);
  });
});
