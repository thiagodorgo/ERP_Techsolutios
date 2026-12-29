import assert from "node:assert/strict";
import test from "node:test";
import { env } from "../../src/config/env.js";
import { HttpVehicleRegistryProvider } from "../../src/modules/parties/external-lookup/external-lookup.http-provider.js";
import {
  createDefaultExternalLookupService,
  createDefaultExternalVehicleLookupService,
  resetExternalLookupRuntimeForTests,
} from "../../src/modules/parties/external-lookup/external-lookup.factory.js";

test("B-LEG-M08-10A reset de testes descarta adaptador e runtime compartilhados", async (t) => {
  const config = {
    CORE_SAAS_PERSISTENCE: "prisma",
    VEHICLE_REGISTRY_ENABLED: true,
    VEHICLE_REGISTRY_BASE_URL: "http://127.0.0.1:1",
    VEHICLE_REGISTRY_ACCOUNT_ID: "test-account",
    VEHICLE_REGISTRY_USERNAME: "synthetic-registry-user",
    VEHICLE_REGISTRY_PASSWORD: "synthetic-registry-password",
    VEHICLE_REGISTRY_OWNER_UNIT_COST: "1.25",
    VEHICLE_REGISTRY_VEHICLE_UNIT_COST: "2.5",
  } as const;
  const previousConfig = Object.fromEntries(Object.keys(config).map((key) => [key, env[key as keyof typeof config]]));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("unexpected_request_during_runtime_creation");
  });

  // A conexão não é aberta: só os construtores da porta e dos dois serviços são exercitados.
  process.env.DATABASE_URL = "postgresql://fixture:fixture@127.0.0.1:1/fixture";
  Object.assign(env, config);
  resetExternalLookupRuntimeForTests();
  try {
    const [owner, vehicle, concurrentOwner] = await Promise.all([
      createDefaultExternalLookupService(),
      createDefaultExternalVehicleLookupService(),
      createDefaultExternalLookupService(),
    ]);
    // O adaptador pertence à composição privada dos dois serviços.
    const provider: unknown = Reflect.get(owner, "provider");
    assert.ok(provider instanceof HttpVehicleRegistryProvider, "runtime pronto seleciona o adaptador HTTP");
    assert.equal(Reflect.get(vehicle, "provider"), provider, "proprietário e veículo compartilham o adaptador");
    assert.equal(owner, concurrentOwner);
    assert.equal(await createDefaultExternalVehicleLookupService(), vehicle);

    resetExternalLookupRuntimeForTests();
    const [nextVehicle, nextOwner] = await Promise.all([
      createDefaultExternalVehicleLookupService(),
      createDefaultExternalLookupService(),
    ]);
    assert.notEqual(nextOwner, owner);
    assert.notEqual(nextVehicle, vehicle);
    assert.notEqual(Reflect.get(nextOwner, "provider"), provider);
    assert.equal(Reflect.get(nextOwner, "provider"), Reflect.get(nextVehicle, "provider"));
    assert.equal(fetch.mock.callCount(), 0, "no HTTP request until an explicit lookup");
  } finally {
    resetExternalLookupRuntimeForTests();
    Object.assign(env, previousConfig);
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  }
});
