import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

// B-LEG-M12-12b — entrada manual em 3 passos (Tela 4 do lote de cadastros): validação na tela, contrato REST dos
// campos novos, setores e UOPs do recorte, erro do servidor que aponta o campo, rascunho no navegador, coluna
// "Setor · UOP" da lista e o dossiê. Dados sintéticos.

import { ProcessIdentityCard } from "../src/modules/patios/processes/components/ProcessIdentityCard";
import { NovoProcessoModal } from "../src/modules/patios/processes/components/NovoProcessoModal";
import { sectorUopLabel } from "../src/modules/patios/processes/pages/ProcessosPage";
import {
  adaptBranchOptionsResponse,
  adaptProcessCreateResponse,
  adaptProcessDetailResponse,
  adaptProcessesResponse,
  firstStepWithError,
  processCreateFieldStep,
  processCreateServerField,
  processCreateServerMessage,
  removalTimesWarning,
  validateProcessCreate,
} from "../src/modules/patios/processes/processes.adapter";
import {
  EMPTY_PROCESS_DRAFT,
  clearProcessDraft,
  processDraftKey,
  readProcessDraft,
  writeProcessDraft,
} from "../src/modules/patios/processes/processes.draft";
import { PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS, buildProcessListFilters } from "../src/modules/patios/processes/processes.list";
import { buildProcessCreateBody, buildQuery } from "../src/modules/patios/processes/processes.service";

const PROFILE = "11111111-1111-4111-8111-111111111111";
const YARD = "22222222-2222-4222-8222-222222222222";
const SECTOR = "33333333-3333-4333-8333-333333333333";
const UOP = "44444444-4444-4444-8444-444444444444";

const minimum = {
  profileId: PROFILE,
  originAuthority: "Autoridade Municipal",
  yardId: YARD,
  branchId: SECTOR,
  uopId: UOP,
  vehiclePlate: "ABC1D23",
  vehicleTypeId: "55555555-5555-4555-8555-555555555555",
  ownerName: "Proprietário Sintético",
  vehicleBrand: "Fabricante",
  vehicleModel: "Modelo",
  vehicleColor: "Cor",
  removalDocumentNumber: "REM-001",
} as const;

class MemoryStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.has(key) ? (this.items.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

test("B-LEG-M12-12b: a tela exige o mínimo da entrada manual e valida hora e km", () => {
  const missing = validateProcessCreate({ profileId: "", originAuthority: "" });
  assert.deepEqual(
    new Set(missing.map((item) => item.field)),
    new Set(["profileId", "originAuthority", "yardId", "vehiclePlate", "ownerName", "vehicleTypeId", "vehicleBrand", "vehicleModel", "vehicleColor", "removalDocumentNumber"]),
  );
  assert.equal(missing.find((item) => item.field === "vehicleModel")?.message, "Informe o modelo.");
  assert.deepEqual(validateProcessCreate({ ...minimum }), []);
  assert.deepEqual(validateProcessCreate({ ...minimum, removalDistanceKm: "18,5", removalCalledTime: "09:40", removalArrivalTime: "10:05" }), []);
  assert.deepEqual(
    validateProcessCreate({ ...minimum, removalCalledTime: "9h40", removalArrivalTime: "24:00", removalDistanceKm: "-1" }).map((item) => item.field),
    ["removalCalledTime", "removalArrivalTime", "removalDistanceKm"],
  );
});

test("B-LEG-M12-12b: chegada antes do chamado é aviso, não erro (a remoção pode passar da meia-noite)", () => {
  assert.deepEqual(validateProcessCreate({ ...minimum, removalCalledTime: "23:50", removalArrivalTime: "00:20" }), []);
  assert.match(removalTimesWarning("23:50", "00:20") ?? "", /A chegada está antes do chamado/);
  assert.match(removalTimesWarning("10:30", "10:15") ?? "", /meia-noite/);
  assert.equal(removalTimesWarning("09:55", "10:40"), null);
  assert.equal(removalTimesWarning("09:55", ""), null);
  assert.equal(removalTimesWarning("9h55", "08:00"), null);
});

test("B-LEG-M12-12b: envia setor, UOP e dados da remoção no contrato REST", () => {
  const body = buildProcessCreateBody({
    ...minimum,
    sealNumber: " LAC-001 ",
    engineNumber: "MOT-001",
    removalCalledTime: "09:55",
    removalArrivalTime: "10:40",
    removalDistanceKm: "18,750",
    removalOriginCity: "Cidade Origem/UF",
    removalDestinationCity: "Cidade Destino/UF",
  });
  assert.deepEqual(
    [body.yard_id, body.branch_id, body.uop_id, body.seal_number, body.engine_number, body.removal_called_time, body.removal_arrival_time, body.removal_distance_km, body.removal_origin_city, body.removal_destination_city],
    [YARD, SECTOR, UOP, "LAC-001", "MOT-001", "09:55", "10:40", "18.750", "Cidade Origem/UF", "Cidade Destino/UF"],
  );
  const bare = buildProcessCreateBody({ ...minimum, branchId: "", uopId: "", sealNumber: "  " });
  for (const key of ["branch_id", "uop_id", "seal_number", "removal_distance_km"]) assert.equal(key in bare, false, `${key} vazio não vai`);
});

test("B-LEG-M12-12b: a lista filtra por setor e mostra a coluna Setor · UOP", () => {
  assert.equal(buildQuery({ yardId: "", plate: "", branchId: SECTOR }), `?branch_id=${SECTOR}`);
  const filters = buildProcessListFilters({
    status: "all",
    yardId: "",
    branchId: SECTOR,
    vehicleTypeId: "",
    queue: "all",
    search: "",
    authority: "",
    periodStart: "",
    periodEnd: "",
    sort: null,
    page: 1,
    pageSize: 25,
  } as never);
  assert.equal(filters.branchId, SECTOR);
  assert.equal(PROCESS_COLUMN_OPTIONS.find((item) => item.key === "sectorUop")?.label, "Setor · UOP");
  assert.ok(PROCESS_DEFAULT_COLUMNS.includes("sectorUop"));
  assert.equal(sectorUopLabel({ branchName: "Setor Norte", uopName: "UOP Centro" }), "Setor Norte · UOP Centro");
  assert.equal(sectorUopLabel({ branchName: "Setor Norte", uopName: null }), "Setor Norte");
  assert.equal(sectorUopLabel({ branchName: null, uopName: null }), null);
  const listed = adaptProcessesResponse({ items: [{ id: "p1", status: "RECEPTION", branchId: SECTOR, branchName: "Setor Norte", uopId: UOP, uopName: "UOP Centro", sealNumber: "LAC-9" }], total: 1 });
  assert.deepEqual(
    [listed.items[0]?.branchName, listed.items[0]?.uopName, listed.items[0]?.sealNumber],
    ["Setor Norte", "UOP Centro", "LAC-9"],
  );
});

test("B-LEG-M12-12b: setores e UOPs do recorte — padrão só se estiver na lista", () => {
  const options = adaptBranchOptionsResponse({
    data: {
      yardId: YARD,
      sectors: [{ id: SECTOR, name: "Setor Norte", kind: "SETOR" }, { id: "x", name: "" }],
      uops: [{ id: UOP, name: "UOP Centro" }],
      defaultBranchId: SECTOR,
      defaultUopId: "fora-da-lista",
    },
  });
  assert.deepEqual(options.sectors, [{ id: SECTOR, name: "Setor Norte" }]);
  assert.deepEqual(options.uops, [{ id: UOP, name: "UOP Centro" }]);
  assert.equal(options.defaultBranchId, SECTOR);
  assert.equal(options.defaultUopId, null);
  assert.deepEqual(adaptBranchOptionsResponse(null), { sectors: [], uops: [], defaultBranchId: null, defaultUopId: null });
});

test("B-LEG-M12-12b: a criação devolve o processo e o aviso de tarifa", () => {
  const created = adaptProcessCreateResponse({
    data: { id: "p1", status: "RECEPTION", warnings: [{ code: "NO_CURRENT_TARIFF", message: "Sem tarifa vigente." }, { code: "", message: "x" }] },
  });
  assert.equal(created.process?.id, "p1");
  assert.deepEqual(created.warnings, [{ code: "NO_CURRENT_TARIFF", message: "Sem tarifa vigente." }]);
  assert.deepEqual(adaptProcessCreateResponse({ data: { id: "p2", status: "RECEPTION" } }).warnings, []);
});

test("B-LEG-M12-12b: o erro do servidor aponta o campo e a tela volta ao passo dele", () => {
  assert.equal(processCreateServerField("vehicleModel"), "vehicleModel");
  assert.equal(processCreateServerField("tenantId"), null);
  assert.equal(processCreateServerField(undefined), null);
  assert.equal(processCreateServerMessage("vehicleModel"), "Falta o modelo do veículo.");
  assert.equal(processCreateFieldStep("vehicleModel"), 0);
  assert.equal(processCreateFieldStep("removalCalledTime"), 1);
  assert.equal(processCreateFieldStep("yardId"), 1);
  assert.equal(firstStepWithError([]), null);
  assert.equal(firstStepWithError([{ field: "yardId", message: "x" }]), 1);
  assert.equal(firstStepWithError([{ field: "yardId", message: "x" }, { field: "vehicleColor", message: "y" }]), 0);
});

test("B-LEG-M12-12b: o cliente HTTP guarda só um identificador de campo do erro", async () => {
  const g = globalThis as unknown as { window?: { localStorage?: unknown; dispatchEvent?: unknown } };
  g.window ??= {};
  g.window.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  g.window.dispatchEvent ??= () => true;
  const { apiRequest, ApiError } = await import("../src/services/api/client");
  const original = globalThis.fetch;
  const reply = (field: unknown) =>
    (async () =>
      new Response(JSON.stringify({ error: { code: "VALIDATION_ERROR", reason: "required", message: "x", field } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
  try {
    globalThis.fetch = reply("vehicleModel");
    await assert.rejects(() => apiRequest("/x"), (error: unknown) => error instanceof ApiError && error.field === "vehicleModel" && error.reason === "required");
    globalThis.fetch = reply("<b>texto livre</b>");
    await assert.rejects(() => apiRequest("/x"), (error: unknown) => error instanceof ApiError && error.field === undefined);
  } finally {
    globalThis.fetch = original;
  }
});

test("B-LEG-M12-12b: rascunho por organização, tolerante a lixo, e sai quando limpo", () => {
  const storage = new MemoryStorage();
  const key = processDraftKey("org-a");
  assert.notEqual(key, processDraftKey("org-b"));
  assert.equal(readProcessDraft(key, storage), null);
  writeProcessDraft(key, { ...EMPTY_PROCESS_DRAFT, step: 1, plate: "ABC1D23", sealNumber: "LAC-9", unidentified: false }, storage);
  const read = readProcessDraft(key, storage);
  assert.deepEqual([read?.step, read?.plate, read?.sealNumber], [1, "ABC1D23", "LAC-9"]);
  storage.setItem(key, JSON.stringify({ step: 9, plate: 42, brand: "Fabricante", ownerAddress: { city: "Cidade", state: 7 }, extra: "ignorado" }));
  const odd = readProcessDraft(key, storage);
  assert.deepEqual([odd?.step, odd?.plate, odd?.brand, odd?.ownerAddress.city, odd?.ownerAddress.state], [2, "", "Fabricante", "Cidade", ""]);
  assert.equal("extra" in (odd ?? {}), false);
  storage.setItem(key, "{não é json");
  assert.equal(readProcessDraft(key, storage), null);
  storage.setItem(key, "[1,2]");
  assert.equal(readProcessDraft(key, storage), null);
  clearProcessDraft(key, storage);
  assert.equal(storage.getItem(key), null);
  assert.equal(readProcessDraft(key, null), null);
});

test("B-LEG-M12-12b: o formulário tem os 3 passos e os campos novos", () => {
  const html = renderToString(<NovoProcessoModal context={{}} onClose={() => undefined} onCreated={() => undefined} />);
  for (const label of [
    "Passo 1 de 3 · Veículo e proprietário",
    "Origem e remoção",
    "Conferir e salvar",
    "Rascunho guardado neste navegador",
    "Lacre",
    "Nº do motor",
    "Tipo de veículo \\*",
    "Fabricante \\*",
    "Pátio \\*",
    "Setor",
    "UOP",
    "Hora do chamado",
    "Chegada ao local",
    "Km percorrido \\(só ida\\)",
    "Cidade de origem",
    "Cidade de destino",
  ]) {
    assert.match(html, new RegExp(label), `${label} está no formulário`);
  }
  assert.doesNotMatch(html, /branch_id|uop_id|tenant|Tenant/);
});

test("B-LEG-M12-12b: o rascunho volta no passo em que parou, com o aviso das horas", () => {
  const storage = new MemoryStorage();
  const g = globalThis as unknown as { window?: Record<string, unknown> };
  const previous = g.window;
  g.window = { ...(previous ?? {}), localStorage: storage };
  try {
    writeProcessDraft(processDraftKey("org-a"), { ...EMPTY_PROCESS_DRAFT, step: 1, plate: "ABC1D23", brand: "Fabricante", sealNumber: "LAC-9", removalCalledTime: "23:50", removalArrivalTime: "00:20" }, storage);
    const html = renderToString(<NovoProcessoModal context={{ tenantId: "org-a" }} onClose={() => undefined} onCreated={() => undefined} />);
    assert.match(html, /Passo 2 de 3 · Origem e remoção/);
    assert.match(html, /feito/);
    assert.match(html, /ABC1D23/);
    assert.match(html, /value="23:50"/);
    assert.match(html, /A chegada está antes do chamado/);
    const other = renderToString(<NovoProcessoModal context={{ tenantId: "org-b" }} onClose={() => undefined} onCreated={() => undefined} />);
    assert.match(other, /Passo 1 de 3 · Veículo e proprietário/);
    assert.doesNotMatch(other, /LAC-9/);
  } finally {
    g.window = previous;
  }
});

test("B-LEG-M12-12b: o dossiê mostra lacre, motor, remoção, setor e UOP", () => {
  const process = adaptProcessDetailResponse({
    data: {
      id: "550e8400-e29b-41d4-a716-446655440000",
      status: "RECEPTION",
      vehiclePlate: "ABC1D23",
      sealNumber: "LAC-9",
      engineNumber: "MOT-1",
      driverName: "Motorista Sintético",
      removalCalledTime: "23:50",
      removalArrivalTime: "00:20",
      removalDistanceKm: "18.75",
      removalOriginCity: "Cidade Origem/UF",
      removalDestinationCity: "Cidade Destino/UF",
      branchId: SECTOR,
      branchName: "Setor Norte",
      uopId: UOP,
      uopName: "UOP Centro",
    },
  });
  assert.ok(process);
  const html = renderToString(<ProcessIdentityCard process={process} yardName="Pátio Sintético" currentSpot={null} />);
  for (const text of ["Lacre", "LAC-9", "Nº do motor", "MOT-1", "Hora do chamado", "23:50", "Chegada ao local", "00:20", "18,75", "Cidade Origem/UF", "Setor Norte", "UOP Centro"]) {
    assert.match(html, new RegExp(text), `${text} no dossiê`);
  }
});
