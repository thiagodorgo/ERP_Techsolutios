import { compileLegacyM08ArchivePlan } from "../../../src/modules/legacy-import/importers/m08.js";
import { LEGACY_M02_TABLE_SPECS } from "../../../src/modules/legacy-import/importers/m02.js";

export const sentinels = ["M01_TEST_TOKEN_91E75", "M01_TEST_SECRET_9E7C5"] as const;

function archiveRow(table: "patios" | "veiculos" | "veiculos_adicional", fields: Record<string, string>) {
  const columns = compileLegacyM08ArchivePlan(table);
  return { ...Object.fromEntries(columns.map(({ column }) => [column, ""])), ...fields };
}

export const patios = ["P1", "P2"].map((pa_id) => ({
  ...archiveRow("patios", {
    pa_empresa: "E1", pa_apagado: "N", pa_razao: `Pátio fictício ${pa_id}`, pa_cpfcnpj: "11222333000181",
  }),
  pa_id, pa_s2p_token: sentinels[0], pa_s2p_secretkey: sentinels[1],
}));

function vehicle(ve_id: string, ve_status: string, ve_patio: string, ve_data_saida = "") {
  return {
    ...archiveRow("veiculos", {
      ve_prop_nome: "Proprietário fictício", ve_prop_cpfcnpj: "52998224725",
    }),
    ve_id, ve_status, ve_patio, ve_data_saida, ve_origem: "O1", ve_empresa: "E1",
    ve_apagado: "N", ve_confirmado: "S", ve_data_entrada: "2026-03-10", ve_hora_entrada: "14:05",
  };
}

export const vehicles = [
  vehicle("5", "5", "P2"),
  vehicle("6", "6", "P1", "2026-04-10"),
  vehicle("8", "8", "P1"),
  vehicle("9", "5", "P-B"),
];

export const additional = [{
  ...archiveRow("veiculos_adicional", { vea_empresa: "E1", vea_comprador_nome: "Comprador fictício", vea_comprador_cpfcnpj: "52998224725" }),
  vea_id: "81", vea_id_veic: "8", vea_bloqueio: "S",
}];

const inspection = LEGACY_M02_TABLE_SPECS.find(({ name }) => name === "vistoria")!;
export const inspections = ["15.01", "24.99"].map((vev_valor_veiculo, index) => ({
  ...Object.fromEntries(inspection.columns.map((column) => [column, null])),
  vev_id: String(index + 1), vev_id_veiculo: vehicles[index]!.ve_id,
  vev_es: "E", vev_data_vistoria: "2026-03-10", vev_valor_veiculo,
}));
