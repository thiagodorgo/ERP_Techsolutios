import { readFileSync } from "node:fs";

import {
  LEGACY_M08_KEY_COLUMNS,
  LEGACY_M08_TABLES,
  type LegacyM08Row,
  type LegacyM08Table,
} from "../../src/modules/legacy-import/importers/m08.js";

const STRUCTURE_ONLY = new Set<LegacyM08Table>([
  "veiculos_emails", "veiculos_enderecos", "veiculos_fones", "veiculos_pessoas",
]);

const ORGANIZATION_COLUMNS: Partial<Record<LegacyM08Table, string>> = {
  atendimento: "at_empresa",
  atendimento_seguradora: "at_empresa",
  autoridades: "au_empresa",
  conta_corrente: "cc_empresa",
  itens_planilha_setor_split: "ips_empresa",
  motoristas: "mt_empresa",
  patio_split: "ps_empresa",
  patios: "pa_empresa",
  pessoas: "pe_empresa",
  veiculos: "ve_empresa",
  veiculos_adicional: "vea_empresa",
  veiculos_apresentar: "ve_empresa",
  veiculos_autorizados: "va_empresa",
  veiculos_documentos: "vd_empresa",
};

function csvColumns(table: LegacyM08Table): readonly string[] {
  return readFileSync(new URL("../../docs/migracao-legado/esquema-esperado.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1)
    .map((line) => line.split(";"))
    .filter(([candidate]) => candidate === table)
    .map(([, column]) => column!);
}

function fixtureRow(table: LegacyM08Table, organization: string, sequence: number): Record<string, unknown> {
  const row = Object.fromEntries(csvColumns(table).map((column) => [column, ""]));
  row[LEGACY_M08_KEY_COLUMNS[table]] = `${sequence}`;
  const organizationColumn = ORGANIZATION_COLUMNS[table];
  if (organizationColumn) row[organizationColumn] = organization;
  if (table === "atendimento") row.at_motorista_nome = `SENTINELA-NOME-0808F3-${organization}-AT`;
  if (table === "autoridades") row.au_descricao = `SENTINELA-NOME-0808F3-${organization}-AU`;
  if (table === "motoristas") row.mt_descricao = `SENTINELA-NOME-0808F3-${organization}-MT`;
  if (table === "veiculos") {
    row.ve_prop_nome = `SENTINELA-NOME-0808F3-${organization}-VE`;
    row.ve_prop_cpfcnpj = sequence % 2 === 0 ? "52998224725" : "11144477735";
    row.ve_data_saida = "";
    row.ve_pagador_nome = "";
    row.ve_condutor_nome = "";
    row.ve_tem_procurador = "N";
    row.ve_qnt_foto_reparo = "0";
    row.ve_qnt_foto_docto = "0";
  }
  return row;
}

export type LegM0808FixtureExpected = {
  readonly totalRows: number;
  readonly awaitingOwnerDecision: number;
  readonly byOrganization: Readonly<Record<string, {
    readonly entries: number; readonly parties: number; readonly partiesCreated: number;
    readonly partiesReused: number; readonly autoMerges: number; readonly suggestions: number;
    readonly held: number; readonly byReason: Readonly<Record<string, number>>;
  }>>;
};

export function buildLegM0808Fixture(options: { readonly organizations: readonly string[] }): {
  readonly rows: Partial<Record<LegacyM08Table, readonly LegacyM08Row[]>>;
  readonly expected: LegM0808FixtureExpected;
} {
  const rows: Partial<Record<LegacyM08Table, LegacyM08Row[]>> = {};
  let sequence = 1;
  for (const table of LEGACY_M08_TABLES) {
    const organizations = STRUCTURE_ONLY.has(table) ? options.organizations.slice(0, 1) : options.organizations;
    rows[table] = organizations.map((organization) => fixtureRow(table, organization, sequence++));
  }
  for (const organization of options.organizations) {
    const base = rows.veiculos!.find((row) => row.ve_empresa === organization)!;
    rows.veiculos!.push(
      { ...base, ve_id: `${sequence++}`, ve_prop_nome: `SENTINELA-NOME-0808F3-${organization}-HOMONIMO`, ve_prop_cpfcnpj: "", ve_prop_fone: "1133334444" },
      { ...base, ve_id: `${sequence++}`, ve_prop_nome: `SENTINELA-NOME-0808F3-${organization}-HOMONIMO`, ve_prop_cpfcnpj: "", ve_prop_fone: "1133334444" },
    );
  }
  const byOrganization = Object.fromEntries(options.organizations.map((organization) => [organization, {
    entries: 16,
    parties: 6,
    partiesCreated: 6,
    partiesReused: 0,
    autoMerges: 0,
    suggestions: 1,
    // CA-46: a linha adicional em branco da fixture (vea_id_veic vazio) não passa mais por
    // legacyDocument/PESSOA_SEM_NOME (2 blocking); vira 1 espera review de vínculo não resolvido.
    held: 12,
    byReason: { TABELA_SEM_USO_NO_CODIGO: 1, DOCUMENTO_INVALIDO: 6, ORPHAN_PARENT: 1, PESSOA_SEM_NOME: 4 },
  }]));
  byOrganization["(sem empresa)"] = {
    entries: 6,
    parties: 0,
    partiesCreated: 0,
    partiesReused: 0,
    autoMerges: 0,
    suggestions: 0,
    held: 0,
    byReason: {},
  };
  return {
    rows,
    expected: {
      totalRows: options.organizations.length * 17 + 4,
      awaitingOwnerDecision: options.organizations.length,
      byOrganization,
    },
  };
}
