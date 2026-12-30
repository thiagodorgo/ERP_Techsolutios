import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { PROVIDER_CATALOG } from "../../../subscription-billing/providers/provider.catalog.js";
import type { FiscalDocument } from "../../fiscal-document.types.js";
import { parsePrivateNfseTaxProfile } from "./private-nfse.profile.js";
import { NfseDispatchClosedError, type NfseIssueRequest, type NfseIssueOutcome, type NfseIssuerContext, type NfseStatusTarget, type NfseStatusResult, type NfseLookupResult, type NfseCancelRequest, type NfseCancelOutcome, type NfseCancelLookupResult, type NfsePdfRequest, type NfsePdfResult } from "../../nfse-issuer.port.js";
import { PRIVATE_NFSE_CONTRACTS, PrivateNfseFailure, privateNfseDecimal, type PrivateNfseDependencies, type PrivateNfseProvider, type PrivateNfseResponse, type NfseWebhookRequest, type NfseWebhookResult } from "./private-nfse.contract.js";

type Body = Record<string, unknown>;
const object = (value: unknown): Body => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Body : {};
const string = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value : undefined;
const segment = (value: string): string => {
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(value)) throw new PrivateNfseFailure("private_reference_invalid");
  return encodeURIComponent(value);
};
const rejection = (): NfseStatusResult => ({ kind: "rejected", code: "private_provider_rejected", message: "O provedor recusou a nota. Confira os dados fiscais com o contador." });

/** Borda comum: nenhuma resposta 2xx, sozinha, confirma emissão ou cancelamento. */
export abstract class PrivateNfseAdapter {
  protected readonly deps: PrivateNfseDependencies;
  readonly cancelIdempotent = false;
  constructor(deps: PrivateNfseDependencies, provider: PrivateNfseProvider) {
    this.deps = { ...deps, binding: Object.freeze({ ...deps.binding, taxProfile: parsePrivateNfseTaxProfile(deps.binding.taxProfile) }) };
    if (deps.binding.providerCode !== provider) throw new NfseDispatchClosedError();
  }
  capabilities() { return { pdf: true, xml: true, cancel: true, replace: false, webhook: true }; }
  async replace(): Promise<{ readonly kind: "unsupported" }> { return { kind: "unsupported" }; }
  protected assertOpen(context?: { tenantId?: string; issuerSettingId?: string }) {
    const b = this.deps.binding;
    if (!this.deps.enabled || !b.active || !b.tenantId || !b.issuerSettingId || !b.credentialSecretRef
      || PRIVATE_NFSE_CONTRACTS[b.providerCode] !== b.contractVersion
      || (b.environment !== "sandbox" && b.environment !== "production")
      || (b.providerCode === "NFEIO" && !b.emitterId)
      || (context && (context.tenantId !== b.tenantId || context.issuerSettingId !== b.issuerSettingId))) throw new NfseDispatchClosedError();
  }
  protected get provider() { return this.deps.binding.providerCode; }
  protected get root() {
    if (this.provider === "FOCUSNFE") return this.deps.binding.route === "municipal" ? "/nfse" : "/nfsen";
    if (this.provider === "NFEIO") return `/v1/companies/${segment(this.deps.binding.emitterId!)}/serviceinvoices`;
    return "/nfse";
  }
  protected async send(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<PrivateNfseResponse> {
    this.assertOpen();
    const token = await this.deps.readSecret(this.deps.binding.credentialSecretRef, "api_token").catch(() => null);
    if (!token) throw new NfseDispatchClosedError();
    const headers: Record<string, string> = this.provider === "FOCUSNFE" ? { Authorization: `Basic ${Buffer.from(`${token}:`).toString("base64")}` }
      : this.provider === "NFEIO" ? { Authorization: token } : { "x-api-key": token };
    let response: PrivateNfseResponse;
    try { response = await this.deps.transport({ provider: this.provider, environment: this.deps.binding.environment, method, path, headers, ...(body !== undefined ? { body } : {}) }); }
    catch { throw new PrivateNfseFailure("private_provider_unavailable"); }
    let serialized: string;
    try { serialized = JSON.stringify([response.body, response.location, response.contentType]); }
    catch { throw new PrivateNfseFailure("private_provider_unavailable"); }
    const sensitive = new Set([token, Buffer.from(token).toString("base64"), Buffer.from(`${token}:`).toString("base64"), ...Object.values(headers)]);
    if (response.status >= 200 && response.status < 300 && [...sensitive].some(value => serialized.includes(value) || (response.bytes && Buffer.from(response.bytes).includes(Buffer.from(value))))) {
      throw new PrivateNfseFailure("private_provider_secret_in_response");
    }
    if (response.status === 429) throw new PrivateNfseFailure("private_provider_rate_limited", response.retryAfterMs);
    if (response.status >= 500 || response.status === 408 || response.status === 425 || response.status < 200 || (response.status >= 300 && response.status < 400)) throw new PrivateNfseFailure("private_provider_unavailable");
    if (response.status === 401 || response.status === 403) throw new NfseDispatchClosedError();
    return response;
  }
  protected status(response: PrivateNfseResponse): NfseStatusResult {
    if (response.status === 404) return { kind: "other", text: "private_provider_not_found" };
    if (response.status >= 400) throw new PrivateNfseFailure("private_provider_lookup_failed");
    const b = object(response.body);
    const state = this.provider === "FOCUSNFE" ? b.status : this.provider === "NFEIO" ? b.flowStatus : b.situacao;
    const states = this.provider === "FOCUSNFE"
      ? { cancelled: "cancelado", rejected: "erro_autorizacao", confirmed: "autorizado", processing: ["processando_autorizacao", "processando_cancelamento"] }
      : this.provider === "NFEIO"
        ? { cancelled: "Cancelled", rejected: "IssueFailed", confirmed: "Issued", processing: ["WaitingSend", "Created", "WaitingCalculateTaxes", "WaitingReturn"] }
        : { cancelled: "CANCELADO", rejected: "REJEITADO", confirmed: "CONCLUIDO", processing: ["PROCESSANDO"] };
    if (state === states.cancelled) return { kind: "cancelled", ...(string(b.protocolo) ? { providerEventId: string(b.protocolo) } : {}) };
    if (state === states.rejected) return rejection();
    if (state === states.confirmed) {
      const number = string(this.provider === "NFEIO" ? b.number : this.provider === "PLUGNOTAS" ? b.numeroNfse : b.numero);
      return number ? { kind: "confirmed", number } : { kind: "other", text: "private_provider_incomplete" };
    }
    if (states.processing.includes(String(state))) return { kind: "processing" };
    return { kind: "other", text: "private_provider_unknown_status" };
  }
  async issue(input: NfseIssueRequest, document?: FiscalDocument): Promise<NfseIssueOutcome> {
    this.assertOpen();
    if (input.issuer.credentialSecretRef !== this.deps.binding.credentialSecretRef) throw new NfseDispatchClosedError();
    const ref = segment(input.stableKey);
    const value = privateNfseDecimal(input.service.amountCents);
    if (!input.issuer.document || !input.issuer.municipalityCode || !input.recipient.documentKey || !input.service.municipalServiceCode || !input.service.description) throw new PrivateNfseFailure("private_fiscal_data_incomplete");
    const body = this.issueBody(input, value, document);
    const response = await this.send("POST", this.provider === "FOCUSNFE" ? `${this.root}?ref=${ref}` : this.root, body);
    const b = object(response.body);
    if (response.status === 409 || (this.provider === "FOCUSNFE" && response.status === 422
      && /j[aá]\s+(?:existe|foi\s+(?:emitid[ao]|utilizad[ao]))/i.test(String(b.mensagem ?? "").slice(0, 1024)))) return { kind: "unknown" };
    if (response.status >= 400) return { kind: "rejected", code: "private_provider_rejected" };
    const documents = Array.isArray(b.documents) ? b.documents : [];
    if (this.provider === "PLUGNOTAS" && documents.length !== 1) return { kind: "unknown" };
    const externalId = this.provider === "FOCUSNFE" ? input.stableKey : this.provider === "NFEIO" ? this.nfeIoReceipt(response) : string(object(documents[0]).id);
    return externalId ? { kind: "accepted", externalId } : { kind: "unknown" };
  }
  private nfeIoReceipt(response: PrivateNfseResponse): string | undefined {
    const bodyId = string(object(response.body).id);
    if (response.status === 201) return bodyId && /^[a-zA-Z0-9_-]{1,160}$/.test(bodyId) ? bodyId : undefined;
    if (response.status !== 202 || !response.location) return undefined;
    try {
      const origin = new URL(PROVIDER_CATALOG.nfeio.hosts[this.deps.binding.environment]).origin;
      const location = new URL(response.location, origin);
      if (location.origin !== origin || location.username || location.password || location.search || location.hash) return undefined;
      const match = /^\/(?:v1\/)?companies\/([a-zA-Z0-9_-]+)\/serviceinvoices\/([a-zA-Z0-9_-]{1,160})$/.exec(location.pathname);
      if (!match || match[1] !== this.deps.binding.emitterId || (bodyId && bodyId !== match[2])) return undefined;
      return match[2];
    } catch { return undefined; }
  }
  protected abstract issueBody(input: NfseIssueRequest, value: string, document?: FiscalDocument): unknown;
  protected targetPath(target: NfseStatusTarget) {
    if (this.provider === "PLUGNOTAS" && "externalId" in target) return `/nfse/consultar/${segment(target.externalId)}`;
    if ("externalId" in target) return `${this.root}/${segment(target.externalId)}`;
    if (this.provider === "FOCUSNFE") return `${this.root}/${segment(target.stableKey)}`;
    if (this.provider === "NFEIO") return `${this.root}/external/${segment(target.stableKey)}`;
    throw new PrivateNfseFailure("private_lookup_requires_issuer");
  }
  async lookup(stableKey: string): Promise<NfseLookupResult> {
    this.assertOpen();
    // PlugNotas exige CNPJ no recovery por idIntegracao. Sem emitente aprovado não se declara ausência.
    const path = this.provider === "PLUGNOTAS"
      ? `/nfse/consultar/${segment(stableKey)}/${segment(this.deps.binding.emitterId ?? "")}`
      : this.targetPath({ stableKey });
    const response = await this.send("GET", path);
    if (response.status === 404) return { found: false };
    if (response.status >= 400) throw new PrivateNfseFailure("private_provider_lookup_failed");
    const list = this.provider === "NFEIO" ? object(response.body).serviceInvoices : undefined;
    let rows = Array.isArray(response.body) ? response.body : Array.isArray(list) ? list : undefined;
    if (this.provider === "NFEIO" && rows) {
      const matches = rows.filter((row) => object(row).externalId === stableKey);
      if (matches.length === 0) return { found: false };
      const live = matches.filter((row) => object(row).flowStatus !== "IssueFailed");
      if (live.length > 1) throw new PrivateNfseFailure("private_provider_ambiguous_lookup");
      rows = live.length ? live : [matches[0]];
    }
    if (rows && rows.length === 0 && this.provider === "NFEIO") return { found: false };
    if (rows && rows.length !== 1) throw new PrivateNfseFailure("private_provider_ambiguous_lookup");
    const b = object(rows ? rows[0] : response.body);
    if (this.provider === "NFEIO" && b.externalId !== stableKey) throw new PrivateNfseFailure("private_provider_reference_mismatch");
    const status = this.status({ ...response, body: b });
    if (status.kind === "rejected") return { found: true, rejected: true, code: "private_provider_rejected" };
    const externalId = this.provider === "FOCUSNFE" ? stableKey : string(b.id);
    if (!externalId) throw new PrivateNfseFailure("private_provider_incomplete");
    return { found: true, externalId };
  }
  async queryStatus(context: NfseIssuerContext, target: NfseStatusTarget): Promise<NfseStatusResult> {
    this.assertOpen(context);
    const response = await this.send("GET", this.targetPath(target));
    if (Array.isArray(response.body)) {
      if (response.body.length !== 1) return { kind: "other", text: "private_provider_ambiguous_lookup" };
      return this.status({ ...response, body: response.body[0] });
    }
    return this.status(response);
  }
  async cancel(input: NfseCancelRequest): Promise<NfseCancelOutcome> {
    this.assertOpen(input.issuer);
    if (!input.reason.trim()) throw new PrivateNfseFailure("private_cancel_reason_required");
    const path = this.provider === "PLUGNOTAS"
      ? `/nfse/cancelar/${segment("externalId" in input.target ? input.target.externalId : "")}`
      : this.targetPath(input.target);
    const response = await this.send(this.provider === "PLUGNOTAS" ? "POST" : "DELETE", path,
      this.provider === "NFEIO" ? undefined : this.provider === "PLUGNOTAS" ? { motivo: input.reason } : { justificativa: input.reason });
    if (response.status === 409) return { kind: "unknown" };
    if (response.status >= 400) return { kind: "rejected", code: "private_provider_cancel_rejected" };
    const body = object(response.body);
    const protocol = this.provider === "PLUGNOTAS" ? string(object(body.data).protocol) ?? string(body.protocol) : string(body.protocolo);
    if (this.provider === "PLUGNOTAS" && !protocol) return { kind: "unknown" };
    return { kind: "accepted", ...(protocol ? { providerEventId: protocol } : {}) };
  }
  async lookupCancel(context: NfseIssuerContext, stableKey: string, target?: NfseStatusTarget): Promise<NfseCancelLookupResult> {
    this.assertOpen(context);
    if (this.provider === "PLUGNOTAS" && !(stableKey.startsWith("nfse-cancel-") && target)) {
      const response = await this.send("GET", `/nfse/cancelar/status/${segment(stableKey)}`);
      if (response.status >= 400) throw new PrivateNfseFailure("private_provider_lookup_failed");
      const data = object(object(response.body).data);
      if (data.protocol !== undefined && data.protocol !== stableKey) throw new PrivateNfseFailure("private_provider_reference_mismatch");
      if (data.status === "CONCLUIDO") return { found: true, outcome: "accepted", providerEventId: string(data.protocol) ?? stableKey };
      if (data.status === "REJEITADO") return { found: true, outcome: "rejected", code: "private_provider_cancel_rejected" };
      return { found: false };
    }
    const status = target ? await this.queryStatus(context, target) : undefined;
    if (status?.kind === "cancelled") return { found: true, outcome: "accepted", ...(status.providerEventId ? { providerEventId: status.providerEventId } : {}) };
    if (status?.kind === "cancel_refused") return { found: true, outcome: "rejected", code: status.code };
    return { found: false };
  }
  private async artifact(request: NfsePdfRequest, format: "pdf" | "xml"): Promise<NfsePdfResult> {
    this.assertOpen(request);
    let path: string;
    if (this.provider === "PLUGNOTAS") path = `/nfse/${format}/${segment(request.externalId)}`;
    else if (this.provider === "NFEIO") path = `${this.root}/${segment(request.externalId)}/${format}`;
    else {
      const response = await this.send("GET", `${this.root}/${segment(request.externalId)}`);
      const b = object(response.body);
      if (this.status(response).kind !== "confirmed" && this.status(response).kind !== "cancelled") throw new PrivateNfseFailure("private_artifact_not_ready");
      let resource = string(format === "pdf" ? b.url_danfse : b.caminho_xml_nota_fiscal ?? b.url_xml);
      if (resource?.startsWith("https://")) {
        const url = new URL(resource);
        const host = new URL(PROVIDER_CATALOG.focusnfe.hosts[this.deps.binding.environment]);
        if (url.origin !== host.origin || url.username || url.password || url.search || url.hash) throw new PrivateNfseFailure("private_artifact_invalid");
        resource = url.pathname;
      }
      if (!resource || !/^\/arquivos[a-zA-Z0-9_./-]*$/.test(resource) || resource.includes("..")) throw new PrivateNfseFailure("private_artifact_invalid");
      path = resource;
    }
    const response = await this.send("GET", path);
    const bytes = response.bytes;
    const mime = response.contentType?.split(";")[0].trim().toLowerCase();
    if (response.status !== 200 || !bytes?.length || bytes.length > 10 * 1024 * 1024
      || (format === "pdf" ? mime !== "application/pdf" : !["application/xml", "text/xml"].includes(mime ?? ""))) throw new PrivateNfseFailure("private_artifact_invalid");
    if (format === "pdf" && Buffer.from(bytes.subarray(0, 5)).toString() !== "%PDF-") throw new PrivateNfseFailure("private_artifact_invalid");
    return { bytes: Uint8Array.from(bytes) };
  }
  fetchPdf(request: NfsePdfRequest) { return this.artifact(request, "pdf"); }
  fetchXml(request: NfsePdfRequest) { return this.artifact(request, "xml"); }
  async verifyWebhook(input: NfseWebhookRequest): Promise<NfseWebhookResult> {
    try {
      this.assertOpen();
      if (input.rawBody.length > 256 * 1024) return { ok: false };
      const secret = await this.deps.readSecret(this.deps.binding.credentialSecretRef, "webhook_secret");
      if (!secret) return { ok: false };
      const expected = this.provider === "NFEIO" ? `sha1=${createHmac("sha1", secret).update(input.rawBody).digest("hex")}` : secret;
      let received = input.headers[this.provider === "NFEIO" ? "x-hub-signature" : "authorization"] ?? "";
      if (this.provider === "NFEIO") {
        if (!/^sha1=[a-fA-F0-9]{40}$/.test(received)) return { ok: false };
        received = received.toLowerCase();
      }
      if (!timingSafeEqual(createHash("sha256").update(expected).digest(), createHash("sha256").update(received).digest())) return { ok: false };
      const body = object(JSON.parse(Buffer.from(input.rawBody).toString("utf8")));
      const externalRef = string(this.provider === "FOCUSNFE" ? body.ref : this.provider === "NFEIO" ? body.externalId : body.idIntegracao);
      if (!externalRef) return { ok: false };
      segment(externalRef);
      return { ok: true, externalRef, eventId: createHash("sha256").update(input.rawBody).digest("hex"),
        ...(this.status({ status: 200, body }).kind === "cancelled" ? { cancelled: true } as const : {}) };
    } catch { return { ok: false }; }
  }
}
