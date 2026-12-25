import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

// B-FROTA-COMPRAS fatia (a): fornecedor com oficina ligada ao cadastro. A categoria segue texto livre.

const supplierBase = {
  id: "sup-1",
  name: "Oficina do Pátio",
  document: null,
  email: null,
  phone: null,
  address: null,
  category: "Serviços",
  notes: null,
  status: "active",
  isActive: true,
  createdAt: "2026-12-18T10:00:00.000Z",
};

test("[CA-01] adapter lê oficina e especialidades (camel e snake) e o padrão é não-oficina", async () => {
  const { adaptSuppliersResponse } = await import("../src/modules/registry/suppliers/suppliers.adapter");

  const data = adaptSuppliersResponse({
    items: [
      { id: "a", name: "Sem campo", category: "Peças" },
      { id: "b", name: "Snake", is_workshop: true, workshop_specialties: ["Mecânica", " Elétrica ", "", 7] },
      { id: "c", name: "Camel", isWorkshop: true, workshopSpecialties: ["Funilaria"], category: "Texto livre qualquer" },
    ],
  });

  assert.equal(data.items[0].isWorkshop, false);
  assert.deepEqual(data.items[0].workshopSpecialties, []);
  assert.equal(data.items[1].isWorkshop, true);
  assert.deepEqual(data.items[1].workshopSpecialties, ["Mecânica", "Elétrica"]);
  assert.equal(data.items[2].isWorkshop, true);
  assert.equal(data.items[2].category, "Texto livre qualquer");
});

test("[CA-01] especialidades: separa por vírgula, sem repetir, e só valem para oficina", async () => {
  const { parseWorkshopSpecialties, validateSupplier } = await import("../src/modules/registry/suppliers/suppliers.adapter");

  assert.deepEqual(parseWorkshopSpecialties(" Mecânica, elétrica ,MECÂNICA,, Elétrica "), ["Mecânica", "elétrica"]);

  // Cadastros 2412: o validador também exige documento + contato + vínculo; estes casos focam só a oficina.
  const completo = { document: "12345678901", phone: "1123456789", accessScopes: [{ type: "BRANCH", resourceId: "b-1" }] } as const;
  const semOficina = validateSupplier({ name: "X", ...completo, isWorkshop: false, workshopSpecialties: ["Mecânica"] });
  assert.deepEqual(semOficina.map((error) => error.field), ["workshopSpecialties"]);

  const muitas = validateSupplier({ name: "X", ...completo, isWorkshop: true, workshopSpecialties: Array.from({ length: 21 }, (_, i) => `E${i}`) });
  assert.deepEqual(muitas.map((error) => error.field), ["workshopSpecialties"]);

  assert.deepEqual(validateSupplier({ name: "X", ...completo, isWorkshop: true, workshopSpecialties: ["Mecânica"] }), []);
});

test("[CA-08] campos de oficina só aparecem com suppliers:workshop (escondidos sem a chave)", async () => {
  // O modal agora usa useYards/useBranches (seletor de vínculo obrigatório), que pedem Auth/Tenant
  // providers e `window.localStorage`. Em renderToString o useEffect não roda: as listas não buscam nada.
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { getElementById: () => null, createElement: () => ({ click() {} }) },
  });

  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { SupplierFormModal } = await import("../src/modules/registry/suppliers/components/SupplierFormModal");
  const supplier = { ...supplierBase, isWorkshop: true, workshopSpecialties: ["Mecânica", "Elétrica"] } as never;

  const render = (props: Record<string, unknown>) =>
    renderToString(
      <AuthProvider>
        <TenantProvider>
          <SupplierFormModal supplier={supplier} context={{}} onClose={() => undefined} onSaved={() => undefined} {...props} />
        </TenantProvider>
      </AuthProvider>,
    );

  const semChave = render({});
  assert.equal(semChave.includes("É oficina"), false);
  assert.equal(semChave.includes("Especialidades da oficina"), false);

  const comChave = render({ canManageWorkshop: true });
  assert.equal(comChave.includes("É oficina"), true);
  assert.equal(comChave.includes("Especialidades da oficina"), true);
  assert.equal(comChave.includes("Mecânica, Elétrica"), true);
});

test("[CA-02] manutenção lê o vínculo tipado ao fornecedor (supplierId, camel e snake; ausente = null)", async () => {
  const { adaptMaintenanceOrdersResponse } = await import("../src/modules/fleet/maintenance/maintenance-orders.adapter");

  const data = adaptMaintenanceOrdersResponse({
    items: [
      { id: "m1", vehicleId: "v1", type: "preventiva", status: "agendada", description: "Troca de óleo", supplier: "Oficina do Pátio", supplier_id: "sup-1" },
      { id: "m2", vehicleId: "v1", type: "preventiva", status: "agendada", description: "Sem vínculo", supplier: "Texto livre" },
    ],
  });

  assert.equal(data.items[0].supplierId, "sup-1");
  assert.equal(data.items[0].supplier, "Oficina do Pátio");
  assert.equal(data.items[1].supplierId, null);
  assert.equal(data.items[1].supplier, "Texto livre");
});
