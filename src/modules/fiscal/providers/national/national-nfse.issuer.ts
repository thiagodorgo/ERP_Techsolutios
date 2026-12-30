import type { FiscalDocument } from "../../fiscal-document.types.js";
import {
  NfseDispatchClosedError,
  type AssertNfseChannelOpen,
  type NfseCancelLookupResult,
  type NfseCancelOutcome,
  type NfseCancelRequest,
  type NfseIssueOutcome,
  type NfseIssueRequest,
  type NfseIssuerPort,
  type NfseLookupResult,
  type NfseIssuerContext,
  type NfseNationalLookupResult,
  type NfseStatusResult,
  type NfseStatusTarget,
} from "../../nfse-issuer.port.js";
import { NationalNfseAdapter } from "./national-nfse.adapter.js";
import {
  buildNationalCancellationRequest,
  type NationalCancellationIssuer,
} from "./national-nfse.cancel-envelope.js";
import { hasNationalDpsIdentity, isValidAccessKey } from "./national-nfse.contract.js";
import { assertNationalCancellationRequest, assertSignedNationalDps } from "./national-nfse.fiscal-xml.js";
import type { NationalNfseHttpClient } from "./national-nfse.http-client.js";
import { buildSignedDps, type DpsSigningPort } from "./national-nfse.signer.js";
import { buildNationalDpsXml, type NationalDpsBuildInput } from "./national-nfse.xml.js";

// Reserva de 30 s. O cliente HTTP tem até 15 s para enviar e receber a resposta.
const CANCEL_PREPARATION_TIMEOUT_MS = 10_000;

type NationalDpsChannel = Pick<NationalDpsBuildInput, "environment" | "applicationVersion" | "issuer"> & {
  readonly nationalTaxCode: string;
  readonly client: NationalNfseHttpClient;
  readonly signer: DpsSigningPort;
};

type NationalActionChannel = NationalCancellationIssuer & {
  readonly municipalRegistration?: string;
  readonly applicationVersion: string;
  readonly client: NationalNfseHttpClient;
  readonly signCancellation: (request: ReturnType<typeof buildNationalCancellationRequest>) => Promise<string>;
};

export type NationalNfseChannelResolver = {
  readonly assertChannelOpen?: AssertNfseChannelOpen;
  /** Resolve dados oficiais e a credencial do issuerSettingId dentro do tenantId da própria nota. */
  readonly resolveDps: (document: FiscalDocument) => Promise<NationalDpsChannel | undefined>;
  readonly resolveAction: (context: NfseIssuerContext & { readonly tenantId: string }) => Promise<NationalActionChannel | undefined>;
};

function buildDeclaration(document: FiscalDocument, channel: NationalDpsChannel): NationalDpsBuildInput {
  if (!hasNationalDpsIdentity(document)) throw new NfseDispatchClosedError();
  const { dpsId, dpsSeries, dpsNumber, serviceSnapshot, recipientSnapshot } = document;
  const { environment, applicationVersion, issuer, nationalTaxCode } = channel;
  return {
    identification: {
      dpsId,
      municipalityCode: serviceSnapshot.issuerMunicipalityCode,
      registrationType: issuer.documentType === "CPF" ? "cpf" : "cnpj",
      registration: issuer.documentKey,
      series: dpsSeries ?? dpsId.slice(-20, -15),
      number: dpsNumber ?? dpsId.slice(-15).replace(/^0+/, ""),
    },
    emittedAt: document.createdAt,
    competenceDate: serviceSnapshot.businessDate,
    environment,
    applicationVersion,
    issuer,
    recipient: {
      documentType: recipientSnapshot.documentType,
      documentKey: recipientSnapshot.documentKey,
      name: recipientSnapshot.displayName,
      address: {
        street: recipientSnapshot.street,
        number: recipientSnapshot.number,
        complement: recipientSnapshot.complement,
        neighborhood: recipientSnapshot.neighborhood,
        municipalityCode: recipientSnapshot.ibgeCode,
        postalCode: recipientSnapshot.postalCode,
      },
    },
    service: {
      nationalTaxCode,
      provisionMunicipalityCode: serviceSnapshot.provisionMunicipalityCode,
      description: serviceSnapshot.description,
    },
    amountCents: serviceSnapshot.amountCents,
  };
}

/** Porta nacional com transporte e credenciais injetados. Instanciar a porta não abre o canal. */
export class NationalNfseIssuer implements NfseIssuerPort {
  readonly cancelIdempotent = false;

  constructor(private readonly channels: NationalNfseChannelResolver, private readonly now = () => new Date()) {}

  async lookup(): Promise<NfseLookupResult> {
    throw new NfseDispatchClosedError();
  }

  async fetchPdf(): Promise<never> {
    throw new NfseDispatchClosedError();
  }

  async issue(request: NfseIssueRequest, document?: FiscalDocument, workerGate?: AssertNfseChannelOpen): Promise<NfseIssueOutcome> {
    const assertChannelOpen = this.operationGate(workerGate);
    if (!document || !hasNationalDpsIdentity(document)) throw new NfseDispatchClosedError();
    await assertChannelOpen?.();
    const channel = await this.channels.resolveDps(document);
    if (!channel || channel.issuer.documentKey !== request.issuer.document ||
        document.serviceSnapshot.issuerMunicipalityCode !== request.issuer.municipalityCode) {
      throw new NfseDispatchClosedError();
    }
    await assertChannelOpen?.();
    const declaration = buildDeclaration(document, channel);
    let signed: Awaited<ReturnType<typeof buildSignedDps>>;
    try {
      signed = await buildSignedDps(declaration, channel.signer);
      assertSignedNationalDps(buildNationalDpsXml(declaration), signed.xml);
    } catch {
      throw new NfseDispatchClosedError();
    }
    const result = await new NationalNfseAdapter(channel.client, undefined, assertChannelOpen).issue(signed);
    return result.kind === "confirmed" ? { ...result, dpsId: signed.dpsId } : result;
  }

  async lookupNationalDps(dpsId: string, document?: FiscalDocument, workerGate?: AssertNfseChannelOpen): Promise<NfseNationalLookupResult> {
    const assertChannelOpen = this.operationGate(workerGate);
    if (!document || !hasNationalDpsIdentity(document) || document.dpsId !== dpsId) return { found: false };
    await assertChannelOpen?.();
    const channel = await this.channels.resolveDps(document);
    if (!channel) throw new NfseDispatchClosedError();
    const xml = buildNationalDpsXml(buildDeclaration(document, channel));
    return new NationalNfseAdapter(channel.client, undefined, assertChannelOpen).lookupDps({ dpsId, xml });
  }

  async queryStatus(context: NfseIssuerContext, target: NfseStatusTarget, workerGate?: AssertNfseChannelOpen): Promise<NfseStatusResult> {
    const assertChannelOpen = this.operationGate(workerGate);
    const accessKey = "externalId" in target ? target.externalId : undefined;
    if (!isValidAccessKey(accessKey)) return { kind: "processing" };
    await assertChannelOpen?.();
    const channel = await this.resolveOriginalIssuer(context);
    const adapter = new NationalNfseAdapter(channel.client, undefined, assertChannelOpen);
    const note = await adapter.query(accessKey, channel);
    if (note.kind !== "confirmed") return { kind: "processing" };
    const event = await adapter.queryCancellation(accessKey, channel);
    if (event.kind === "accepted") return { kind: "cancelled", providerEventId: event.providerEventId };
    return { kind: "confirmed", accessKey: note.accessKey, number: note.number };
  }

  async cancel(request: NfseCancelRequest): Promise<NfseCancelOutcome> {
    if (!("externalId" in request.target) || !isValidAccessKey(request.target.externalId)) {
      throw new NfseDispatchClosedError();
    }
    const accessKey = request.target.externalId;
    const operationGate = this.operationGate();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new NfseDispatchClosedError());
      }, CANCEL_PREPARATION_TIMEOUT_MS);
    });
    const assertChannelOpen = async () => {
      if (expired) throw new NfseDispatchClosedError();
      await Promise.race([deadline, operationGate?.()]);
    };
    try {
      await assertChannelOpen();
      const channel = await Promise.race([deadline, this.resolveOriginalIssuer(request.issuer)]);
      await assertChannelOpen();
      let signed: string;
      try {
        const unsigned = buildNationalCancellationRequest(accessKey, channel, request.reason, channel.applicationVersion, this.now());
        signed = await Promise.race([deadline, channel.signCancellation(unsigned)]);
        assertNationalCancellationRequest(signed, accessKey, channel, request.reason);
      } catch {
        throw new NfseDispatchClosedError();
      }
      return await new NationalNfseAdapter(channel.client, undefined, assertChannelOpen)
        .cancel(accessKey, channel, request.reason, signed, request.onConnected);
    } finally {
      clearTimeout(timer);
    }
  }

  async lookupCancel(
    context: NfseIssuerContext, _stableKey: string, target?: NfseStatusTarget, workerGate?: AssertNfseChannelOpen,
  ): Promise<NfseCancelLookupResult> {
    const assertChannelOpen = this.operationGate(workerGate);
    if (!target || !("externalId" in target) || !isValidAccessKey(target.externalId)) return { found: false };
    await assertChannelOpen?.();
    const channel = await this.resolveOriginalIssuer(context);
    const event = await new NationalNfseAdapter(channel.client, undefined, assertChannelOpen).queryCancellation(target.externalId, channel);
    return event.kind === "accepted" ? { found: true, outcome: "accepted", providerEventId: event.providerEventId } : { found: false };
  }

  private operationGate(workerGate?: AssertNfseChannelOpen): AssertNfseChannelOpen | undefined {
    const channelGate = this.channels.assertChannelOpen;
    if (!channelGate) return workerGate;
    return async () => {
      await workerGate?.();
      await channelGate.call(this.channels);
    };
  }

  private async resolveOriginalIssuer(context: NfseIssuerContext | undefined): Promise<NationalActionChannel> {
    if (!context?.tenantId) throw new NfseDispatchClosedError();
    const channel = await this.channels.resolveAction({ ...context, tenantId: context.tenantId });
    if (!channel || channel.documentKey !== context.document) throw new NfseDispatchClosedError();
    return channel;
  }
}
