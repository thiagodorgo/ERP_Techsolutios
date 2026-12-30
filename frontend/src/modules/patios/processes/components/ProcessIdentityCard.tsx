import { MapPin } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router-dom";

import { Card } from "../../../../components/ui";
import { formatDateTime } from "../processes.adapter";
import type { ProcessDetail, ProcessOwnerAddress } from "../processes.types";

// Ω-VID PR-07 — Identificação/origem + Local de guarda extraídos da ProcessoDossiePage para reuso na aba "Visão
// Geral" do VehicleDossieModal (mesmo conteúdo, sem duplicar). §allowlist: currentProcessId/tenant_id NUNCA
// renderizados; só placa/marca/modelo/cor/ano/chassi/RENAVAM, órgão/agente, nº do procedimento e datas.
const infoGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 };
const labelStyle: CSSProperties = { fontSize: 11, color: "var(--tela-texto-3)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".03em" };
const valueStyle: CSSProperties = { fontSize: 14, color: "var(--text-strong)" };
const spotRow: CSSProperties = { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" };

export function ProcessIdentityCard({
  process,
  yardName,
  currentSpot,
  spotUnread = false,
  vehicleTypeName,
  canOpenServiceOrder = false,
  removalParties,
}: {
  readonly process: ProcessDetail;
  readonly yardName: string | null;
  readonly currentSpot: { readonly code: string } | null;
  /** A leitura da vaga falhou: sem vaga conhecida, a tela diz que não sabe. */
  readonly spotUnread?: boolean;
  readonly vehicleTypeName?: string | null;
  readonly canOpenServiceOrder?: boolean;
  /** Nomes de quem fez a remoção, só para quem lê os cadastros; ausente = não mostra. */
  readonly removalParties?: readonly { readonly label: string; readonly name: string }[];
}) {
  return (
    <>
      <Card title="Identificação e origem">
        <div style={infoGrid}>
          <Info label="Placa" value={process.vehiclePlate ?? (process.vehicleUnidentified ? "Não identificado" : "—")} />
          <Info label="Marca / Modelo" value={[process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" ") || "—"} />
          <Info label="Cor" value={process.vehicleColor ?? "—"} />
          <Info label="Ano" value={process.vehicleYear != null ? String(process.vehicleYear) : "—"} />
          <Info label="Chassi" value={process.vehicleChassis ?? "—"} />
          <Info label="RENAVAM" value={process.vehicleRenavam ?? "—"} />
          <Info label="Tipo de veículo" value={vehicleTypeName ?? "—"} />
          <Info label="Documento de remoção" value={process.removalDocumentNumber ?? "—"} />
          <Info
            label="Ordem de serviço"
            value={!process.serviceOrderId ? "Sem OS vinculada" : canOpenServiceOrder ? <Link to={`/work-orders/${encodeURIComponent(process.serviceOrderId)}`} className="pat-link">Abrir a OS vinculada</Link> : "OS vinculada"}
          />
          {process.sealNumber ? <Info label="Lacre" value={process.sealNumber} /> : null}
          {process.engineNumber ? <Info label="Nº do motor" value={process.engineNumber} /> : null}
          {(removalParties ?? []).map((party) => <Info key={party.label} label={party.label} value={party.name} />)}
          <Info label="Motorista" value={process.driverName ?? "—"} />
          <Info label="Proprietário" value={process.ownerName ?? "—"} />
          <Info label="Endereço do proprietário" value={formatOwnerAddress(process.ownerAddress)} />
          <Info label="Órgão / agente" value={process.originAgentName ?? "—"} />
          <Info label="Nº do procedimento" value={process.authorityCaseNumber ?? "—"} />
          <Info label="Nº do auto/BO" value={process.incidentReportNumber ?? "—"} />
          <Info label="Entrada no pátio" value={formatDateTime(process.enteredAt)} />
          {/* B-LEG-M12-12C: antes da recepção, a data que a entrada informou (vale só quando a recepção confirma). */}
          {!process.enteredAt && process.declaredEnteredAt ? (
            <Info label="Entrada informada" value={`${formatDateTime(process.declaredEnteredAt)} — confirma na recepção`} />
          ) : null}
          {process.entryRecordOnly ? (
            <Info
              label="Entrada usada na cobrança"
              value={`${process.billingEnteredAt ? formatDateTime(process.billingEnteredAt) : "Sem data"} — a correção não mudou a cobrança`}
            />
          ) : null}
          {process.frozenAt ? <Info label="Congelamento" value={formatDateTime(process.frozenAt)} /> : null}
          {process.vehicleUnidentified && process.unidentifiedReason ? <Info label="Justificativa (não identificado)" value={process.unidentifiedReason} /> : null}
          {process.removalCalledTime ? <Info label="Hora do chamado" value={process.removalCalledTime} /> : null}
          {process.removalArrivalTime ? <Info label="Chegada ao local" value={process.removalArrivalTime} /> : null}
          {process.removalDistanceKm ? <Info label="Km percorrido (só ida)" value={process.removalDistanceKm.replace(".", ",")} /> : null}
          {process.removalOriginCity ? <Info label="Cidade de origem" value={process.removalOriginCity} /> : null}
          {process.removalDestinationCity ? <Info label="Cidade de destino" value={process.removalDestinationCity} /> : null}
        </div>
      </Card>

      <Card title="Local de guarda">
        <div style={spotRow}>
          <MapPin size={16} aria-hidden color="var(--tela-info)" />
          <span style={valueStyle}>
            {yardName ? yardName : process.yardId ? "Pátio" : "Ainda sem pátio definido"}
            {currentSpot ? ` · Vaga ${currentSpot.code}${spotUnread ? " na última leitura; não foi possível conferir agora" : ""}` : !process.yardId ? "" : spotUnread ? " · Não foi possível ler a vaga" : " · Sem vaga alocada"}
          </span>
        </div>
        {/* B-LEG-M12-12b — setor e UOP da entrada, pelos nomes que o servidor resolve. */}
        <div style={{ ...infoGrid, marginTop: 12 }}>
          <Info label="Setor" value={process.branchName ?? "—"} />
          <Info label="UOP" value={process.uopName ?? "—"} />
        </div>
      </Card>
    </>
  );
}

function Info({ label, value }: { readonly label: string; readonly value: ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span style={labelStyle}>{label}</span>
      <span style={valueStyle}>{value}</span>
    </div>
  );
}

function formatOwnerAddress(address: ProcessOwnerAddress | null | undefined): string {
  if (!address) return "—";
  const parts = [address.street, address.number, address.complement, address.neighborhood, address.city, address.state].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "—";
}

export default ProcessIdentityCard;
