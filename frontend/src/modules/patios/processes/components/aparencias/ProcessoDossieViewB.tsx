import { AlertTriangle, CalendarClock, Camera, FileText, Link2 } from "lucide-react";
import { useState } from "react";

import { KpiStatCard } from "../../../../../components/patterns";
import { Card, Tabs } from "../../../../../components/ui";
import { NO_SERVER_DATA } from "../../processes.list";
import type { InspectionView } from "../../processes.types";
import { formatCount } from "./ProcessosViewA";
import {
  activeRestrictions,
  daysInYard,
  LegalRestrictionsCard,
  OperationalProfileCard,
  ReleaseChecksCard,
  type ProcessoDossieViewProps,
} from "./ProcessoDossieViewA";

// B-LEG-M01-04 (fatia 04b) — Ficha do processo, aparência B · "Indicadores no topo e abas" (referência aprovada
// `screen-refs/processo-dossie-3opcoes.reference.html`, opção B). Cinco indicadores que abrem a aba correspondente e o
// mesmo conteúdo da A repartido em abas. EMENDA 04b-M, E-M.3: "Fotos obrigatórias" mostra só a situação que o servidor
// devolve (`complete`); a contagem "X de Y" não tem campo no servidor e NÃO é calculada aqui a partir das fotos.

export const DOSSIE_TABS = [
  { id: "resumo", label: "Resumo" },
  { id: "ident", label: "Identificação" },
  { id: "custodia", label: "Custódia e vaga" },
  { id: "vistoria", label: "Vistoria e fotos" },
  { id: "docs", label: "Documentos" },
  { id: "liberacao", label: "Débitos e liberação" },
  { id: "linha", label: "Linha do tempo" },
] as const;
type TabId = (typeof DOSSIE_TABS)[number]["id"];

/** Situação das fotos obrigatórias: só o `complete` do servidor (sem vistoria, nada a afirmar). */
export function photosStatus(inspection: InspectionView): string {
  if (!inspection) return "Sem vistoria";
  return inspection.complete ? "Completa" : "Incompleta";
}

/** Nome do conjunto exigido: o rótulo da posição que o servidor devolve; sem ele, o código em texto corrido. */
export function requiredSetLabel(inspection: NonNullable<InspectionView>, code: string): string {
  const label = inspection.positions.find((position) => position.code === code)?.label;
  if (label) return label;
  const words = code.toLowerCase().split("_").join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function RequiredSetsCard({ inspection }: { readonly inspection: InspectionView }) {
  return (
    <Card title="Conjuntos exigidos">
      {!inspection ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>A vistoria de recepção ainda não foi registrada.</p>
      ) : inspection.requiredSets.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>O servidor não exige conjunto de fotos para este processo.</p>
      ) : (
        <>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
            {inspection.requiredSets.map((code) => (
              <li key={code}>{requiredSetLabel(inspection, code)}</li>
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

export function ProcessoDossieViewB(props: ProcessoDossieViewProps) {
  const { process, header, banners, sections, inspection, release, releaseFailed, documentsCount, initialSection, now } = props;
  const [tab, setTab] = useState<TabId>(() => (DOSSIE_TABS.some((item) => item.id === initialSection) ? (initialSection as TabId) : "resumo"));
  const active = activeRestrictions(process, now).length;
  const days = daysInYard(process, now);

  return (
    <div data-aparencia="B" className="page-stack">
      {header}
      {banners}
      <div className="pat-kpi-row pat-kpi-row--5">
        <KpiStatCard icon={AlertTriangle} iconColor="var(--color-status-escalated)" iconBg="var(--surface-panel-muted)" value={active} label="Restrições ativas" hint="registradas no sistema" onClick={() => setTab("resumo")} pressed={tab === "resumo"} />
        <KpiStatCard icon={CalendarClock} iconColor="var(--color-status-info)" iconBg="var(--surface-panel-muted)" value={days === null ? "—" : days} label="Dias no pátio" hint="desde a entrada" onClick={() => setTab("custodia")} pressed={tab === "custodia"} />
        <KpiStatCard
          icon={Camera}
          iconColor={inspection?.complete ? "var(--color-status-success)" : "var(--color-status-warning)"}
          iconBg="var(--surface-panel-muted)"
          value={photosStatus(inspection)}
          label="Fotos obrigatórias"
          hint={`fotos por conjunto: ${NO_SERVER_DATA}`}
          onClick={() => setTab("vistoria")}
          pressed={tab === "vistoria"}
        />
        <KpiStatCard icon={FileText} iconColor="var(--color-status-info)" iconBg="var(--surface-panel-muted)" value={formatCount(documentsCount)} label="Documentos recebidos" hint="ofícios não anulados" onClick={() => setTab("docs")} pressed={tab === "docs"} />
        <KpiStatCard icon={Link2} iconColor="var(--color-status-audit)" iconBg="var(--surface-panel-muted)" value={process.custodySeqHead} label="Eventos encadeados" hint="registro de custódia" onClick={() => setTab("linha")} pressed={tab === "linha"} />
      </div>

      <Tabs tabs={DOSSIE_TABS.map((item) => ({ id: item.id, label: item.label }))} active={tab} onChange={(id) => setTab(id as TabId)} />

      <div role="tabpanel" aria-label={DOSSIE_TABS.find((item) => item.id === tab)?.label} className="page-stack">
        {tab === "resumo" ? (
          <>
            <LegalRestrictionsCard process={process} now={now} />
            <OperationalProfileCard profile={process.operationalProfile} />
            {sections.integrity}
          </>
        ) : null}
        {tab === "ident" ? sections.identity : null}
        {tab === "custodia" ? (
          <>
            {sections.history}
            {sections.checklist}
            {sections.fsm}
          </>
        ) : null}
        {tab === "vistoria" ? (
          <>
            <RequiredSetsCard inspection={inspection} />
            {sections.inspection}
          </>
        ) : null}
        {tab === "docs" ? sections.documents : null}
        {tab === "liberacao" ? (
          <>
            <ReleaseChecksCard release={release} failed={releaseFailed} />
            {sections.debts}
            {sections.release}
            {sections.auction}
          </>
        ) : null}
        {tab === "linha" ? sections.timeline : null}
      </div>
    </div>
  );
}
