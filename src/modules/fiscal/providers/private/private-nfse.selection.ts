import { FiscalDocumentError } from "../../fiscal-document.types.js";
import type { TenantFiscalSetting } from "../../fiscal.types.js";
import type { FiscalDocument } from "../../fiscal-document.types.js";
import { NfseDispatchClosedError } from "../../nfse-issuer.port.js";
import { PRIVATE_NFSE_CONTRACTS, privateNfseProfileReady, type PrivateNfseBinding, type PrivateNfseProvider } from "./private-nfse.contract.js";

export function isPrivateNfseProvider(value: unknown): value is PrivateNfseProvider {
  return typeof value === "string" && Object.hasOwn(PRIVATE_NFSE_CONTRACTS, value);
}

export function privateNfseBinding(setting: TenantFiscalSetting, tenantId: string, historical = false): PrivateNfseBinding | undefined {
  if (setting.providerCode === undefined || setting.providerCode === "NATIONAL") return undefined;
  if (!isPrivateNfseProvider(setting.providerCode) || setting.tenantId !== tenantId) throw closedSelection();
  return Object.freeze({
    tenantId, issuerSettingId: setting.id, providerCode: setting.providerCode,
    environment: setting.providerEnvironment ?? "sandbox", contractVersion: setting.providerContractVersion ?? "",
    credentialSecretRef: setting.credentialSecretRef,
    emitterId: setting.providerCode === "PLUGNOTAS" ? setting.issuerDocument : setting.providerEmitterId,
    active: setting.status === "ACTIVE" || (historical && setting.status === "RETIRED"),
    route: setting.providerRoute ?? "municipal",
    taxProfile: setting.providerFiscalProfile,
  });
}

/** Roda com a seleção lida na transação, antes de alocar qualquer número. Não lê o cofre. */
export function assertPrivateNfseReservation(setting: TenantFiscalSetting, tenantId: string, enabled: boolean, credentialAvailable = false, nationalServiceCode?: string): void {
  if (setting.providerCode === undefined || setting.providerCode === "NATIONAL") return;
  if (!enabled) throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "private_channel_disabled", "O canal privado de emissão de nota está desligado.");
  const binding = privateNfseBinding(setting, tenantId);
  if (binding?.providerCode === "FOCUSNFE" && binding.route === "national" && (!nationalServiceCode || !/^\d{6}$/.test(nationalServiceCode))) throw closedSelection();
  if (!binding?.active || !credentialAvailable || !privateNfseProfileReady(binding) || !binding.credentialSecretRef || PRIVATE_NFSE_CONTRACTS[binding.providerCode] !== binding.contractVersion
    || (binding.providerCode === "NFEIO" && !binding.emitterId)) throw closedSelection();
}

function closedSelection() {
  return new FiscalDocumentError(422, "FISCAL_SETTING_PENDING", "private_fiscal_setting_pending", "Confirme a versão fiscal e o emitente deste provedor com o contador.");
}

export function assertPrivateNfseDocumentBinding(document: FiscalDocument, binding?: PrivateNfseBinding): void {
  if (!binding || binding.tenantId !== document.tenantId || binding.issuerSettingId !== document.issuerSettingId
    || binding.providerCode !== document.providerCode || binding.contractVersion !== document.providerContractVersion) throw new NfseDispatchClosedError();
}
