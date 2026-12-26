export type M10ParityNormalizer =
  | "text"
  | "active"
  | "sector"
  | "delegation"
  | "yard"
  | "normalizeLegacyPlate"
  | "providerVehicleKindFromLegacy"
  | "supplier"
  | "archiveBranch"
  | "authorizationDate"
  | "usualPlate"
  | "credentialUnit"
  | "credentialStatus"
  | "convertLegacyCallStatus"
  | "legacyCallInstant"
  | "cityName"
  | "callAuthority"
  | "decimalText"
  | "nonNegativeDecimalText"
  | "dispatchOperator";

type CatalogSource = { readonly sourceTable: string; readonly sourceColumns: readonly string[] };
export type M10ParityCatalogEntry = CatalogSource & (
  | { readonly klass: "source_key" }
  | {
      readonly klass: "gate_only" | "not_applicable";
      readonly reasonCode: "gate_only" | "owner_without_projection" | "archive_only";
    }
  | {
      readonly klass: "compared" | "resolution" | "composite";
      readonly targetModel: string;
      readonly targetColumn: string;
      readonly normalizer: M10ParityNormalizer;
    }
);

export const M10_PARITY_CATALOG: readonly M10ParityCatalogEntry[] = [
  { sourceTable: "setores", sourceColumns: ["st_id"], klass: "source_key" },
  { sourceTable: "setores", sourceColumns: ["st_descricao"], klass: "compared", targetModel: "AuthorityUnit", targetColumn: "name", normalizer: "text" },
  { sourceTable: "setores", sourceColumns: ["st_apagado"], klass: "compared", targetModel: "AuthorityUnit", targetColumn: "is_active", normalizer: "active" },
  { sourceTable: "delegacias", sourceColumns: ["de_id"], klass: "source_key" },
  { sourceTable: "delegacias", sourceColumns: ["de_nome"], klass: "compared", targetModel: "AuthorityUnit", targetColumn: "name", normalizer: "text" },
  { sourceTable: "delegacias", sourceColumns: ["de_setor"], klass: "resolution", targetModel: "AuthorityUnit", targetColumn: "parent_unit_id", normalizer: "sector" },
  { sourceTable: "delegacias", sourceColumns: ["de_apagado"], klass: "compared", targetModel: "AuthorityUnit", targetColumn: "is_active", normalizer: "active" },
  { sourceTable: "uop", sourceColumns: ["uop_id"], klass: "source_key" },
  { sourceTable: "uop", sourceColumns: ["uop_nome"], klass: "compared", targetModel: "AuthorityUnit", targetColumn: "name", normalizer: "text" },
  { sourceTable: "uop", sourceColumns: ["uop_delegacia"], klass: "resolution", targetModel: "AuthorityUnit", targetColumn: "parent_unit_id", normalizer: "delegation" },
  { sourceTable: "uop", sourceColumns: ["uop_patio"], klass: "resolution", targetModel: "AuthorityUnit", targetColumn: "default_yard_id", normalizer: "yard" },
  { sourceTable: "uop", sourceColumns: ["uop_apagado"], klass: "compared", targetModel: "AuthorityUnit", targetColumn: "is_active", normalizer: "active" },
  { sourceTable: "reboques", sourceColumns: ["rb_id"], klass: "source_key" },
  { sourceTable: "reboques", sourceColumns: ["rb_placa"], klass: "compared", targetModel: "ProviderVehicle", targetColumn: "plate", normalizer: "normalizeLegacyPlate" },
  { sourceTable: "reboques", sourceColumns: ["rb_tipo"], klass: "compared", targetModel: "ProviderVehicle", targetColumn: "kind", normalizer: "providerVehicleKindFromLegacy" },
  { sourceTable: "reboques", sourceColumns: ["rb_auto_socorro"], klass: "resolution", targetModel: "ProviderVehicle", targetColumn: "supplier_id", normalizer: "supplier" },
  { sourceTable: "reboques", sourceColumns: ["rb_apagado"], klass: "compared", targetModel: "ProviderVehicle", targetColumn: "is_active", normalizer: "active" },
  { sourceTable: "reboques", sourceColumns: ["rb_empresa"], klass: "resolution", targetModel: "ProviderVehicle", targetColumn: "branch_id", normalizer: "archiveBranch" },
  { sourceTable: "veiculos_autorizados", sourceColumns: ["va_id"], klass: "source_key" },
  { sourceTable: "veiculos_autorizados", sourceColumns: ["va_placa_reboque"], klass: "resolution", targetModel: "ProviderVehicle", targetColumn: "plate", normalizer: "normalizeLegacyPlate" },
  { sourceTable: "veiculos_autorizados", sourceColumns: ["va_liberado_ate", "va_apagado"], klass: "composite", targetModel: "ProviderVehicle", targetColumn: "authorized_until", normalizer: "authorizationDate" },
  { sourceTable: "veiculos_autorizados", sourceColumns: ["va_empresa"], klass: "gate_only", reasonCode: "gate_only" },
  { sourceTable: "veiculos_autorizados", sourceColumns: ["va_placa"], klass: "not_applicable", reasonCode: "archive_only" },
  { sourceTable: "motoristas", sourceColumns: ["mt_id"], klass: "source_key" },
  { sourceTable: "motoristas", sourceColumns: ["mt_auto_socorro"], klass: "resolution", targetModel: "TowDriver", targetColumn: "supplier_id", normalizer: "supplier" },
  { sourceTable: "motoristas", sourceColumns: ["mt_placa"], klass: "resolution", targetModel: "TowDriver", targetColumn: "usual_vehicle_id", normalizer: "usualPlate" },
  { sourceTable: "motoristas", sourceColumns: ["mt_apagado"], klass: "compared", targetModel: "TowDriver", targetColumn: "is_active", normalizer: "active" },
  { sourceTable: "motoristas", sourceColumns: ["mt_empresa"], klass: "resolution", targetModel: "TowDriver", targetColumn: "branch_id", normalizer: "archiveBranch" },
  { sourceTable: "autoridades", sourceColumns: ["au_id"], klass: "source_key" },
  { sourceTable: "autoridades", sourceColumns: ["au_descricao"], klass: "compared", targetModel: "AuthorityCredential", targetColumn: "agent_name", normalizer: "text" },
  { sourceTable: "autoridades", sourceColumns: ["au_orgao", "au_delegacia", "au_uop", "au_setor"], klass: "composite", targetModel: "AuthorityCredential", targetColumn: "authority_unit_id", normalizer: "credentialUnit" },
  { sourceTable: "autoridades", sourceColumns: ["au_registro"], klass: "compared", targetModel: "AuthorityCredential", targetColumn: "registration_number", normalizer: "text" },
  { sourceTable: "autoridades", sourceColumns: ["au_cart_funcional"], klass: "compared", targetModel: "AuthorityCredential", targetColumn: "functional_card", normalizer: "text" },
  { sourceTable: "autoridades", sourceColumns: ["au_apagado"], klass: "compared", targetModel: "AuthorityCredential", targetColumn: "status", normalizer: "credentialStatus" },
  { sourceTable: "autoridades", sourceColumns: ["au_empresa"], klass: "gate_only", reasonCode: "gate_only" },
  { sourceTable: "atendimento", sourceColumns: ["at_id"], klass: "source_key" },
  { sourceTable: "atendimento", sourceColumns: ["at_aberto", "at_em_atendimento", "at_chegou"], klass: "composite", targetModel: "WorkOrder", targetColumn: "status", normalizer: "convertLegacyCallStatus" },
  { sourceTable: "atendimento", sourceColumns: ["at_data", "at_hora"], klass: "composite", targetModel: "WorkOrder", targetColumn: "removal_requested_at", normalizer: "legacyCallInstant" },
  { sourceTable: "atendimento", sourceColumns: ["at_tipo_ocorrencia"], klass: "compared", targetModel: "WorkOrder", targetColumn: "occurrence_type", normalizer: "text" },
  { sourceTable: "atendimento", sourceColumns: ["at_endereco"], klass: "compared", targetModel: "WorkOrder", targetColumn: "service_address", normalizer: "text" },
  { sourceTable: "atendimento", sourceColumns: ["at_cidade"], klass: "resolution", targetModel: "WorkOrder", targetColumn: "service_city", normalizer: "cityName" },
  { sourceTable: "atendimento", sourceColumns: ["at_autoridade"], klass: "resolution", targetModel: "WorkOrder", targetColumn: "authority_unit_id", normalizer: "callAuthority" },
  { sourceTable: "atendimento", sourceColumns: ["at_autoridade_latitude"], klass: "compared", targetModel: "WorkOrder", targetColumn: "service_latitude", normalizer: "decimalText" },
  { sourceTable: "atendimento", sourceColumns: ["at_autoridade_longitude"], klass: "compared", targetModel: "WorkOrder", targetColumn: "service_longitude", normalizer: "decimalText" },
  { sourceTable: "atendimento", sourceColumns: ["at_km_ate_entrega"], klass: "compared", targetModel: "WorkOrder", targetColumn: "tow_km_to_delivery", normalizer: "nonNegativeDecimalText" },
  { sourceTable: "atendimento", sourceColumns: ["at_motorista"], klass: "resolution", targetModel: "FieldDispatchEvent", targetColumn: "operator_user_id", normalizer: "dispatchOperator" },
  { sourceTable: "atendimento", sourceColumns: ["at_motorista_latitude"], klass: "compared", targetModel: "FieldDispatchEvent", targetColumn: "latitude", normalizer: "decimalText" },
  { sourceTable: "atendimento", sourceColumns: ["at_motorista_longitude"], klass: "compared", targetModel: "FieldDispatchEvent", targetColumn: "longitude", normalizer: "decimalText" },
  { sourceTable: "atendimento", sourceColumns: ["at_motorista_latitude_atual"], klass: "compared", targetModel: "FieldDispatchEvent", targetColumn: "latitude_atual", normalizer: "decimalText" },
  { sourceTable: "atendimento", sourceColumns: ["at_motorista_longitude_atual"], klass: "compared", targetModel: "FieldDispatchEvent", targetColumn: "longitude_atual", normalizer: "decimalText" },
  { sourceTable: "atendimento", sourceColumns: ["at_km_ate_chegada"], klass: "compared", targetModel: "FieldDispatchEvent", targetColumn: "km_ate_chegada", normalizer: "nonNegativeDecimalText" },
  { sourceTable: "atendimento", sourceColumns: ["at_empresa"], klass: "gate_only", reasonCode: "gate_only" },
  { sourceTable: "veiculos", sourceColumns: ["ve_id", "ve_motivo_chamado", "ve_cid_origem", "ve_cid_destino", "ve_uf_origem", "ve_uf_destino"], klass: "not_applicable", reasonCode: "owner_without_projection" },
  { sourceTable: "atendimento_seguradora", sourceColumns: ["at_id", "at_data"], klass: "not_applicable", reasonCode: "archive_only" },
];
