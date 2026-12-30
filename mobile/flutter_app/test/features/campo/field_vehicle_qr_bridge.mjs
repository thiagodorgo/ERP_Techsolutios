import assert from "node:assert/strict";
import { QrVehicleLabelSheet } from "../../../../../frontend/src/modules/patios/processes/qr-label/QrLabelPrintAction.tsx";
import { QrCode } from "../../../../../frontend/src/components/QrCode.tsx";

process.env.NODE_ENV = "test";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.PORTAL_LOG_SECRET = "field-vehicle-qr-test-only";

const [
  { env },
  { deriveImpoundQrKey, signImpoundQrCode },
  { getMemoryImpoundRepositoryForTests },
  { createFieldVehicleQrHandler },
  { InMemoryWorkOrderRepository },
  { WorkOrderService },
] = await Promise.all([
  import("../../../../../src/config/env.ts"),
  import("../../../../../src/modules/impound/impound.qr-code.ts"),
  import("../../../../../src/modules/impound/impound.service.ts"),
  import("../../../../../src/modules/work-orders/work-order-field-qr.ts"),
  import("../../../../../src/modules/work-orders/work-order.repository.ts"),
  import("../../../../../src/modules/work-orders/work-order.service.ts"),
]);

const tenantId = "organizacao-teste";
const userId = "operador-teste";
const processId = "12345678-1234-4123-8123-123456789012";
const orders = new InMemoryWorkOrderRepository();
const order = await orders.create({
  tenantId, assignedOperatorId: userId, code: "OS-QR", title: "OS de teste",
  serviceDetails: { plate: "ABC1D23", vehicle: "Sedã", color: "Azul" },
});
await getMemoryImpoundRepositoryForTests().createProcess({
  id: processId, tenantId, serviceOrderId: order.id, vehiclePlate: "ABC1D23",
  yardId: "patio-teste", profileId: "perfil-teste", createdBy: userId, updatedBy: userId,
  originAuthority: "Autoridade de teste",
  openingEvent: { actorId: userId, occurredAt: new Date("2026-01-01T00:00:00Z"), eventType: "PROCESS_OPENED", payload: {} },
});

const code = signImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), processId);
globalThis.window = { location: { origin: "https://app.example" } };
const sheet = QrVehicleLabelSheet({ code, plate: "ABC1D23" });
const qr = sheet.props.children.find(({ type }) => type === QrCode);
assert.ok(qr, "a folha de impressão contém um QR");
const label = QrCode(qr.props).props.value;

const scanned = process.argv[2];
if (scanned === undefined) {
  console.log(JSON.stringify({ label }));
} else {
  const service = new WorkOrderService(orders);
  const handler = createFieldVehicleQrHandler(async () => service, "work_orders:read");
  let status = 200;
  let body;
  const readerId = process.argv[3] === "other" ? "outro-operador" : userId;
  await handler({
    actor: { userId: readerId },
    tenantContext: { tenantId, userId: readerId, roles: ["technician"], permissions: ["work_orders:read", "mobile:tow:access"] },
    body: { code: scanned },
  }, {
    setHeader() {},
    status(value) { status = value; return this; },
    json(value) { body = value; return this; },
  });
  console.log(JSON.stringify({ status, body }));
}
