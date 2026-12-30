import { ClosedNfseIssuer, NfseDispatchClosedError, type NfseIssuerPort, type NfseIssueRequest, type NfseProviderStamp, type NfseIssuerContext, type NfseStatusTarget, type NfseCancelRequest, type NfsePdfRequest, type AssertNfseChannelOpen } from "../../nfse-issuer.port.js";
import type { FiscalDocument } from "../../fiscal-document.types.js";
import { createNfseIssuerRegistry } from "../../nfse-provider.registry.js";
import { FocusNfseIssuer } from "../focusnfe/focusnfe.adapter.js";
import { NfeIoNfseIssuer } from "../nfeio/nfeio.adapter.js";
import { PlugNotasNfseIssuer } from "../plugnotas/plugnotas.adapter.js";
import type { PrivateNfseBinding, PrivateNfseDependencies, NfseWebhookRequest } from "./private-nfse.contract.js";

export type PrivateNfseRuntimeDependencies = {
  readonly enabled: boolean;
  readonly national: NfseIssuerPort;
  /** Consulta autorizada ao cofre, sem expor o segredo. Ausente fecha o canal. */
  readonly credentialsAvailable?: (selection: PrivateNfseBinding) => Promise<boolean>;
  readonly readSecret: (selection: PrivateNfseBinding, kind: "api_token" | "webhook_secret") => Promise<string | null>;
  readonly transport: PrivateNfseDependencies["transport"];
};

/** O domínio continua usando NfseIssuerPort. Não há seleção global mutável ou fallback. */
export function createPrivateNfseRuntime(deps: PrivateNfseRuntimeDependencies) {
  const registry = createNfseIssuerRegistry({
    enabled: deps.enabled, national: deps.national,
    createPrivate(binding) {
      const adapterDeps = { enabled: deps.enabled, binding, transport: deps.transport,
        readSecret: (_ref: string, kind: "api_token" | "webhook_secret") => deps.readSecret(binding, kind) };
      switch (binding.providerCode) {
        case "FOCUSNFE": return new FocusNfseIssuer(adapterDeps);
        case "NFEIO": return new NfeIoNfseIssuer(adapterDeps);
        case "PLUGNOTAS": return new PlugNotasNfseIssuer(adapterDeps);
      }
    },
  });
  async function resolve(selection?: PrivateNfseBinding, context?: { tenantId?: string; issuerSettingId: string; providerStamp?: NfseProviderStamp }): Promise<NfseIssuerPort> {
    if (!selection) {
      if (context?.providerStamp) throw new NfseDispatchClosedError();
      return deps.national;
    }
    if (!deps.enabled || (context && (context.tenantId !== selection.tenantId || context.issuerSettingId !== selection.issuerSettingId))) throw new NfseDispatchClosedError();
    const port = registry.resolve(selection);
    if (port instanceof ClosedNfseIssuer) throw new NfseDispatchClosedError();
    if (!await deps.credentialsAvailable?.(selection).catch(() => false)) throw new NfseDispatchClosedError();
    return port;
  }
  const runtime = {
    cancelIdempotent: false,
    capabilities(selection?: PrivateNfseBinding) {
      const closed = new ClosedNfseIssuer().capabilities();
      try { return registry.resolve(selection).capabilities?.() ?? closed; } catch { return closed; }
    },
    async assertReady(selection?: PrivateNfseBinding) { await resolve(selection); },
    async issue(request: NfseIssueRequest, document?: FiscalDocument, gate?: AssertNfseChannelOpen) {
      if (document && document.providerCode !== "NATIONAL" && document.providerCode != null && !request.providerSelection) throw new NfseDispatchClosedError();
      if (request.providerStamp && !request.providerSelection) throw new NfseDispatchClosedError();
      const port = await resolve(request.providerSelection);
      if (request.providerSelection && document && (document.tenantId !== request.providerSelection.tenantId || document.issuerSettingId !== request.providerSelection.issuerSettingId || document.providerCode !== request.providerSelection.providerCode || document.providerContractVersion !== request.providerSelection.contractVersion)) throw new NfseDispatchClosedError();
      return port.issue(request, document, gate);
    },
    async lookup(key: string, stamp?: NfseProviderStamp, selection?: PrivateNfseBinding) {
      if (stamp && !selection) throw new NfseDispatchClosedError();
      return (await resolve(selection)).lookup(key, stamp);
    },
    async lookupNationalDps(id: string, document?: FiscalDocument, gate?: AssertNfseChannelOpen) {
      if (!deps.national.lookupNationalDps) throw new NfseDispatchClosedError();
      return deps.national.lookupNationalDps(id, document, gate);
    },
    async queryStatus(context: NfseIssuerContext, target: NfseStatusTarget, gate?: AssertNfseChannelOpen) {
      if (context.providerStamp && !context.providerSelection) throw new NfseDispatchClosedError();
      const port = await resolve(context.providerSelection, context);
      if (!port.queryStatus) throw new NfseDispatchClosedError();
      return port.queryStatus(context, target, gate);
    },
    async cancel(request: NfseCancelRequest) {
      const port = await resolve(request.issuer.providerSelection, request.issuer);
      if (!port.cancel) throw new NfseDispatchClosedError();
      return port.cancel(request);
    },
    async lookupCancel(context: NfseIssuerContext, key: string, target?: NfseStatusTarget, gate?: AssertNfseChannelOpen) {
      const port = await resolve(context.providerSelection, context);
      if (!port.lookupCancel) throw new NfseDispatchClosedError();
      return port.lookupCancel(context, key, target, gate);
    },
    async fetchPdf(request: NfsePdfRequest) {
      return (await resolve(request.providerSelection, request)).fetchPdf(request);
    },
    async fetchXml(request: NfsePdfRequest) {
      const port = await resolve(request.providerSelection, request);
      if (!port.fetchXml) throw new NfseDispatchClosedError();
      return port.fetchXml(request);
    },
    async verifyWebhook(request: NfseWebhookRequest & { readonly providerSelection?: PrivateNfseBinding }) {
      if (!request.providerSelection) return { ok: false } as const;
      try {
        const port = await resolve(request.providerSelection);
        return await port.verifyWebhook?.(request) ?? { ok: false } as const;
      } catch { return { ok: false } as const; }
    },
    async replace(): Promise<{ readonly kind: "unsupported" }> { return { kind: "unsupported" }; },
  } satisfies NfseIssuerPort;
  return runtime;
}
