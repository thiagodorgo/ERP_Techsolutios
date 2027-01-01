import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Somente na janela, com banco descartável migrado. Exercita pedidos autorizados de quatro gestores.
test("DB-R1/DB-K1 dois pátios por organização: opções, trajeto e quilometragem autorizados", { timeout: 900_000 }, async () => {
  assert.ok(process.env.DATABASE_URL, "Executar na janela com Postgres descartável migrado.");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const { requireMapaDatabaseUrl } = await import("./helpers/b-mapa-db.js");
  const databaseUrl = requireMapaDatabaseUrl();
  const { TODOS_OS_MODULOS } = await import("./helpers/san3-18-modulos.js");
  const { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, novoUsuario, entrar, portador } = await import("./helpers/users-seg-desativado-sessao.js");
  const previous = process.env.ERP_VEHICLE_TRACKING_ENABLED;
  process.env.ERP_VEHICLE_TRACKING_ENABLED = "true";
  const h = await montarSessaoReal(databaseUrl);
  try {
    const fixtures: Array<{ headers: Record<string, string>; vehicleId: string; unbasedId: string; profileId: string; latitude: number }> = [];
    for (const orgLabel of ["rastro-a", "rastro-b"]) {
      const { tenantId } = await novaOrganizacao(h, orgLabel);
      await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
      const branch = await h.admin.branch.create({ data: { tenant_id: tenantId, name: "Filial sintética", code: "RASTRO" } });
      const unbased = await h.admin.vehicle.create({ data: { tenant_id: tenantId, plate: "RDB1009", model: "Sem base" } });
      for (const index of [0, 1]) {
        const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: `Pátio ${index}`, address: "Endereço sintético" } });
        const manager = await novoUsuario(h, tenantId, `gestor-${index}`, "manager");
        const technician = await novoUsuario(h, tenantId, `profissional-${index}`, "field_technician");
        await h.admin.userAccessScope.createMany({ data: [manager, technician].map(person => ({ tenant_id: tenantId, user_id: person.userId, scope_type: "YARD", yard_id: yard.id, created_by: manager.userId, updated_by: manager.userId })) });
        const profile = await h.admin.operatorProfile.create({ data: { tenant_id: tenantId, user_id: technician.userId, full_name: "Profissional sintético", phone: "11999990000", tracking_consent: false } });
        // Estado de leitura: aceite já registrado pelo titular após a criação do perfil.
        await h.admin.operatorProfile.update({ where: { id: profile.id }, data: { tracking_consent: true, tracking_consent_at: new Date("2027-01-01T00:00:00Z") } });
        const latitude = -23 - index * 0.01;
        await h.admin.telemetryEvent.createMany({ data: [0, 1].map(point => ({ tenant_id: tenantId, operator_profile_id: profile.id, event_type: "heartbeat", captured_at: new Date(`2027-01-01T1${point}:00:00Z`), lat: latitude + point * 0.001, lng: -46, accuracy_m: 5, client_action_id: randomUUID() })) });
        const vehicle = await h.admin.vehicle.create({ data: { tenant_id: tenantId, plate: `RDB100${index}`, model: "Guincho sintético", base_yard_id: yard.id } });
        const binding = await h.admin.vehicleTrackingBinding.create({ data: { tenant_id: tenantId, vehicle_id: vehicle.id, instance_key: randomUUID(), external_device_key: randomUUID() } });
        const location = await h.admin.fieldOperatorLocation.create({ data: { tenant_id: tenantId, operator_user_id: technician.userId, source: "traccar", latitude, longitude: -46, recorded_at: new Date("2027-01-01T10:00:00Z"), metadata: {} } });
        await h.admin.traccarIngressReceipt.create({ data: { tenant_id: tenantId, instance_key: binding.instance_key, message_kind: "position", external_event_key: "a".repeat(64), payload_digest: "b".repeat(64), binding_id: binding.id, vehicle_id: vehicle.id, location_id: location.id, traccar_device_id: "1", fix_time: new Date("2027-01-01T10:00:00Z") } });
        const session = await entrar(h, { tenantId, email: manager.email, password: manager.password });
        fixtures.push({ headers: portador(session.accessToken), vehicleId: vehicle.id, unbasedId: unbased.id, profileId: profile.id, latitude });
      }
    }
    for (const fixture of fixtures) {
      const get = async (path: string) => {
        const response = await fetch(`${h.baseUrl}/api/v1${path}`, { headers: fixture.headers });
        const body = await response.json();
        assert.equal(response.status, 200, `${path}: ${JSON.stringify(body)}`);
        return body;
      };
      const window = "from=2027-01-01T00:00:00Z&to=2027-01-01T23:00:00Z";
      const options = await get("/telemetry/vehicle-options");
      assert.deepEqual(options.data.map((row: { id: string }) => row.id).sort(), [fixture.vehicleId, fixture.unbasedId].sort());
      const vehicleTrack = await get(`/telemetry/vehicle-track?vehicleId=${fixture.vehicleId}&${window}`);
      assert.deepEqual(vehicleTrack.data, [{ capturedAt: "2027-01-01T10:00:00.000Z", lat: fixture.latitude, lng: -46, accuracyM: null }]);
      const track = await get(`/telemetry/track?professionalId=${fixture.profileId}&${window}`);
      assert.equal(track.data.length, 2);
      const mileage = await get(`/telemetry/km?professionalId=${fixture.profileId}&${window}`);
      assert.equal(mileage.data.length, 1);
      assert.equal(mileage.data[0].pointsUsed, 2);
      assert.ok(mileage.data[0].kmTotal > 0);
    }
  } finally {
    await desmontarSessaoReal(h);
    if (previous === undefined) delete process.env.ERP_VEHICLE_TRACKING_ENABLED;
    else process.env.ERP_VEHICLE_TRACKING_ENABLED = previous;
  }
});
