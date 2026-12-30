import { useState } from "react";
import type { ReactNode } from "react";

import { Card } from "../../../../../components/ui";
import type { ReleaseView } from "../../../release/release.types";
import { formatDate, NO_SERVER_DATA } from "../../processes.adapter";
import { photoPositionLabel } from "../../recepcao.logic";
import type { DossieSectionId } from "./ProcessoDossieViewC";
import { InspectionAbsence } from "../RecepcaoPanel";
import type { ImpoundStatus, InspectionView, LegalRestriction, OperationalProfile, ProcessDetail, VerifyResult } from "../../processes.types";

// B-LEG-M01-04 (fatia 04b) — peças da Ficha do processo (`screen-refs/processo-dossie-3opcoes.reference.html`). A tela
// tem aparência única (C, B-CONFIGURACOES-USUARIO D1). Os painéis (vistoria, ofícios, débitos, liberação…) são montados
// no CONTÊINER (`ProcessoDossiePage.tsx`) e chegam aqui prontos.

/** As seções que o contêiner monta (painéis com estado e ações próprios). */
export type DossieSections = {
  readonly identity: ReactNode;
  readonly integrity: ReactNode;
  readonly timeline: ReactNode;
  readonly history: ReactNode;
  readonly inspection: ReactNode;
  readonly documents: ReactNode;
  readonly checklist: ReactNode;
  readonly fsm: ReactNode;
  readonly entryComposition?: ReactNode;
  readonly debts: ReactNode;
  readonly release: ReactNode;
  readonly auction: ReactNode;
};

export type ProcessoDossieViewProps = {
  readonly process: ProcessDetail;
  /** Cabeçalho com a placa, a situação e as ações da ficha. */
  readonly header: ReactNode;
  /** Avisos de estado (desatualizado, erro com dado em tela). */
  readonly banners: ReactNode;
  readonly sections: DossieSections;
  readonly inspection: InspectionView;
  readonly verify: VerifyResult | null;
  /** Liberação do servidor: `undefined` carregando; `null` ainda não aberta. */
  readonly release: ReleaseView | null | undefined;
  readonly releaseFailed: boolean;
  /** Ofícios recebidos (não anulados): `undefined` carregando; `null` sem resposta. */
  readonly documentsCount: number | null | undefined;
  /** Seção pedida pelo endereço (ex.: `vistoria` para `#vistoria-fotos`). */
  readonly initialSection: string | null;
  readonly onOpenSections?: (ids: readonly DossieSectionId[]) => void;
  readonly now: Date;
  /** Ação do cartão de restrições (encerrar), montada pela página. */
  readonly restrictionsAction?: ReactNode;
};

export const NOT_INFORMED = "Não informado";
const NO_RESTRICTION_FICHA = "Nenhuma restrição registrada para este veículo. Isso não quer dizer que ele esteja livre de restrição: confira os órgãos antes de liberar.";

/** Ativa = já começou e não terminou (fim nulo ou no futuro). */
export function isActiveRestriction(restriction: LegalRestriction, now: Date): boolean {
  const from = new Date(restriction.validFrom);
  if (!Number.isNaN(from.getTime()) && from.getTime() > now.getTime()) return false;
  if (restriction.validTo === null) return true;
  const to = new Date(restriction.validTo);
  return Number.isNaN(to.getTime()) ? true : to.getTime() > now.getTime();
}

export function activeRestrictions(process: ProcessDetail, now: Date): readonly LegalRestriction[] {
  return (process.legalRestrictions ?? []).filter((item) => isActiveRestriction(item, now));
}

/** Dias desde a entrada (a data é do servidor; a conta é só a diferença de dias). */
export function daysInYard(process: ProcessDetail, now: Date): number | null {
  if (!process.enteredAt) return null;
  const entered = new Date(process.enteredAt);
  if (Number.isNaN(entered.getTime())) return null;
  return Math.max(0, Math.floor((now.getTime() - entered.getTime()) / 86_400_000));
}

const thStyle = { textAlign: "left", fontSize: 11, fontWeight: 700, color: "var(--text-secondary)", padding: "6px 8px", borderBottom: "1px solid var(--border-subtle)" } as const;
const tdStyle = { fontSize: 13, padding: "8px", borderBottom: "1px solid var(--border-subtle)", verticalAlign: "top" } as const;

function RestrictionRows({ rows }: { readonly rows: readonly LegalRestriction[] }) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th scope="col" style={thStyle}>Tipo</th>
            <th scope="col" style={thStyle}>Motivo</th>
            <th scope="col" style={thStyle}>Origem</th>
            <th scope="col" style={thStyle}>Desde</th>
            <th scope="col" style={thStyle}>Até</th>
            <th scope="col" style={thStyle}>Nº do processo judicial</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <tr key={item.id}>
              <td style={tdStyle}>
                <strong>{item.typeLabel}</strong>
              </td>
              <td style={tdStyle}>{item.reason}</td>
              <td style={tdStyle}>{item.originLabel}</td>
              <td style={tdStyle} className="dense-col-tabular">{formatDate(item.validFrom)}</td>
              <td style={tdStyle} className="dense-col-tabular">{item.validTo ? formatDate(item.validTo) : "Em aberto"}</td>
              <td style={tdStyle} className="pat-mono">{item.caseNumber ?? "Não se aplica"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Restrições legais da ficha: as ativas com tipo, motivo, origem e datas; as encerradas ficam recolhidas. */
export function LegalRestrictionsCard({ process, now, action }: { readonly process: ProcessDetail; readonly now: Date; readonly action?: ReactNode }) {
  const [showClosed, setShowClosed] = useState(false);
  const all = process.legalRestrictions ?? [];
  const active = all.filter((item) => isActiveRestriction(item, now));
  const closed = all.filter((item) => !isActiveRestriction(item, now));
  const count = (
    <span style={{ fontSize: "var(--text-sm)", fontWeight: 700, color: active.length > 0 ? "var(--color-status-escalated)" : "var(--text-secondary)" }}>
      {active.length} {active.length === 1 ? "ativa" : "ativas"}
    </span>
  );
  return (
    <div data-secao="restricoes">
      <Card title="Restrições legais" action={count}>
        {all.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>{NO_RESTRICTION_FICHA}</p>
        ) : (
          <>
            {active.length > 0 ? <RestrictionRows rows={active} /> : <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>Nenhuma restrição ativa registrada no sistema.</p>}
            {closed.length > 0 ? (
              <div style={{ marginTop: 10 }}>
                <button type="button" className="pat-link" aria-expanded={showClosed} onClick={() => setShowClosed((value) => !value)}>
                  {showClosed ? `Ocultar ${closed.length} ${closed.length === 1 ? "encerrada" : "encerradas"}` : `Ver ${closed.length} ${closed.length === 1 ? "encerrada" : "encerradas"}`}
                </button>
                {showClosed ? <RestrictionRows rows={closed} /> : null}
              </div>
            ) : null}
          </>
        )}
        {action}
      </Card>
    </div>
  );
}

function money(value: string | null): string {
  if (value === null) return NOT_INFORMED;
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : value;
}

/** Perfil operacional da remoção: valores como o servidor devolve; ausente é "Não informado", nunca zero. */
export function OperationalProfileCard({ profile }: { readonly profile: OperationalProfile | null | undefined }) {
  const field = (label: string, value: string) => (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{value}</span>
    </div>
  );
  return (
    <div data-secao="perfil">
      <Card title="Perfil operacional">
        <div className="pat-ab-detail-grid dossie-ficha__perfil">
          {field("Km da remoção", profile?.removalKm ? `${profile.removalKm} km` : NOT_INFORMED)}
          {field("Plataforma usada", profile?.removalPlatformType ?? NOT_INFORMED)}
          {field("Valor declarado do veículo", profile && profile.declaredVehicleValue === undefined ? "Valor não disponível para o seu perfil" : money(profile?.declaredVehicleValue ?? null))}
        </div>
      </Card>
    </div>
  );
}

const CUSTODY_ENDED: readonly ImpoundStatus[] = ["AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"];

/** Sem liberação em curso: o servidor responde igual antes de abrir e depois de concluir; quem separa é a etapa do processo. */
export function noReleaseText(status: ImpoundStatus): string {
  if (status === "RELEASED") return "A liberação foi concluída. Não há requisito pendente.";
  if (CUSTODY_ENDED.includes(status)) return "Não há liberação em andamento: a custódia deste processo já terminou.";
  return "A liberação ainda não foi aberta. A lista do que falta aparece quando ela começa.";
}

/** Requisitos da liberação: os checks da liberação, como o servidor devolve. Sem liberação em curso, diz por quê. */
export function ReleaseChecksCard({ release, failed, status }: { readonly release: ReleaseView | null | undefined; readonly failed: boolean; readonly status: ImpoundStatus }) {
  let body: ReactNode;
  if (failed) body = <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>Não foi possível consultar a liberação agora.</p>;
  else if (release === undefined) body = <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>Carregando…</p>;
  else if (release === null) body = <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>{noReleaseText(status)}</p>;
  else if (release.checks.length === 0) body = <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>A liberação está aberta e o servidor não devolveu nenhuma conferência.</p>;
  else {
    body = (
      <ul style={{ margin: 0, paddingLeft: 0, listStyle: "none", display: "grid", gap: 6 }}>
        {release.checks.map((check) => (
          <li key={check.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13 }}>
            <span>{check.label}</span>
            <strong style={{ color: check.satisfied ? "var(--color-status-success)" : "var(--color-status-warning)" }}>{check.satisfied ? "Atendido" : "Pendente"}</strong>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div data-secao="falta-liberar">
      <Card title="Requisitos da liberação">{body}</Card>
    </div>
  );
}

/** Situação das fotos obrigatórias: só o `complete` do servidor (sem a vistoria, nada a afirmar: ela pode não existir ou não ter sido lida). */
export function photosStatus(inspection: InspectionView): string {
  if (!inspection) return "Sem dados";
  return inspection.complete ? "Completa" : "Incompleta";
}

export function RequiredSetsCard({ inspection }: { readonly inspection: InspectionView }) {
  return (
    <Card title="Conjuntos exigidos">
      {!inspection ? (
        <InspectionAbsence>
          <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>A vistoria de recepção ainda não foi registrada.</p>
        </InspectionAbsence>
      ) : inspection.requiredSets.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>O servidor não exige conjunto de fotos para este processo.</p>
      ) : (
        <>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
            {inspection.requiredSets.map((code) => (
              <li key={code}>{photoPositionLabel(inspection.positions, code)}</li>
            ))}
          </ul>
          <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--text-secondary)" }}>
            Situação: <strong>{photosStatus(inspection)}</strong> · fotos feitas de cada conjunto: {NO_SERVER_DATA}
          </p>
        </>
      )}
    </Card>
  );
}
