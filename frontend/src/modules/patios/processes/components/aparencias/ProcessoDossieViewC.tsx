import { AlertTriangle, Camera, FileText, Link2 } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { DenseExpandableRow } from "../../../../../components/dense-list";
import { KpiStatCard } from "../../../../../components/patterns";
import { Card } from "../../../../../components/ui";
import { formatCount, NO_RESTRICTION_TEXT } from "../../processes.adapter";
import { photosStatus, RequiredSetsCard } from "./ProcessoDossieViewB";
import {
  activeRestrictions,
  daysInYard,
  LegalRestrictionsCard,
  OperationalProfileCard,
  noReleaseText,
  ReleaseChecksCard,
  type ProcessoDossieViewProps,
} from "./ProcessoDossieViewA";

// B-LEG-M01-04 (fatia 04b) — Ficha do processo, aparência C · "Resumo em blocos e seções que abrem" (referência aprovada
// `screen-refs/processo-dossie-3opcoes.reference.html`, opção C). Blocos com as contagens da B (clicar abre a seção), o
// mesmo conteúdo da A em seções de uma linha com o resumo em texto, que abrem logo abaixo (uma por vez; Enter, Espaço e
// Escape — o `DenseExpandableRow` da biblioteca), e ao lado o que falta para liberar e a integridade do registro.
// EMENDA 04b-M, E-M.3: sem liberação aberta, o quadro DIZ isso; a lista do que falta nunca é montada a partir das seções.

type SectionId = "restricoes" | "perfil" | "ident" | "custodia" | "vistoria" | "docs" | "liberacao" | "linha";

export function ProcessoDossieViewC(props: ProcessoDossieViewProps) {
  const { process, header, banners, sections, inspection, release, releaseFailed, documentsCount, initialSection, now, restrictionsAction } = props;
  const [open, setOpen] = useState<SectionId | null>(() => (initialSection === "vistoria" || initialSection === "custodia" ? initialSection : "restricoes"));
  const active = activeRestrictions(process, now);
  const days = daysInYard(process, now);
  const toggle = (id: SectionId) => setOpen((current) => (current === id ? null : id));

  const rows: readonly { readonly id: SectionId; readonly label: string; readonly summary: string; readonly content: ReactNode }[] = [
    {
      id: "restricoes",
      label: "Restrições legais",
      summary: active.length > 0 ? `${active.length} ${active.length === 1 ? "ativa" : "ativas"}: ${active.map((item) => item.typeLabel).join(", ")}` : NO_RESTRICTION_TEXT,
      content: <LegalRestrictionsCard process={process} now={now} action={restrictionsAction} />,
    },
    {
      id: "perfil",
      label: "Perfil operacional",
      summary: process.operationalProfile?.removalPlatformType ?? "Km, plataforma e valor declarado",
      content: <OperationalProfileCard profile={process.operationalProfile} />,
    },
    { id: "ident", label: "Identificação", summary: [process.vehicleBrand, process.vehicleModel, process.vehicleColor].filter(Boolean).join(" · ") || "Dados do veículo", content: sections.identity },
    {
      id: "custodia",
      label: "Custódia e vaga",
      summary: days === null ? "Sem data de entrada" : `${days} dia(s) no pátio`,
      content: (
        <>
          {sections.history}
          {sections.checklist}
          {sections.fsm}
        </>
      ),
    },
    {
      id: "vistoria",
      label: "Vistoria e fotos",
      summary: `Fotos obrigatórias: ${photosStatus(inspection)}`,
      content: (
        <>
          <RequiredSetsCard inspection={inspection} />
          {sections.inspection}
        </>
      ),
    },
    { id: "docs", label: "Documentos", summary: `${formatCount(documentsCount)} ofício(s) recebido(s)`, content: sections.documents },
    {
      id: "liberacao",
      label: sections.debts ? "Débitos e liberação" : "Liberação",
      summary: sections.debts ? "Guia de débitos, liberação e leilão" : "Liberação e leilão",
      content: (
        <>
          {sections.entryComposition}
          {sections.debts}
          {sections.release}
          {sections.auction}
        </>
      ),
    },
    { id: "linha", label: "Linha do tempo", summary: `${process.custodySeqHead} evento(s) encadeado(s)`, content: sections.timeline },
  ];

  // Sem liberação aberta (404 do servidor): o quadro diz isso e não lista nada.
  const releaseBox =
    release === null && !releaseFailed ? (
      <div data-secao="falta-liberar">
        <Card title="O que falta para liberar">
          <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>{noReleaseText(process.status)}</p>
        </Card>
      </div>
    ) : (
      <ReleaseChecksCard release={release} failed={releaseFailed} status={process.status} />
    );

  return (
    <div data-aparencia="C" className="page-stack">
      {header}
      {banners}
      <div className="pat-kpi-row pat-kpi-row--4">
        <KpiStatCard icon={AlertTriangle} iconColor="var(--color-status-escalated)" iconBg="var(--surface-panel-muted)" value={active.length} label="Restrições ativas" hint="registradas no sistema" onClick={() => setOpen("restricoes")} pressed={open === "restricoes"} />
        <KpiStatCard
          icon={Camera}
          iconColor={inspection?.complete ? "var(--color-status-success)" : "var(--color-status-warning)"}
          iconBg="var(--surface-panel-muted)"
          value={photosStatus(inspection)}
          label="Fotos obrigatórias"
          hint="situação da vistoria de recepção"
          onClick={() => setOpen("vistoria")}
          pressed={open === "vistoria"}
        />
        <KpiStatCard icon={FileText} iconColor="var(--color-status-info)" iconBg="var(--surface-panel-muted)" value={formatCount(documentsCount)} label="Documentos recebidos" hint="ofícios não anulados" onClick={() => setOpen("docs")} pressed={open === "docs"} />
        <KpiStatCard icon={Link2} iconColor="var(--color-status-audit)" iconBg="var(--surface-panel-muted)" value={process.custodySeqHead} label="Eventos encadeados" hint="registro de custódia" onClick={() => setOpen("linha")} pressed={open === "linha"} />
      </div>

      <div className="dossie-ficha__mesa">
        <Card title="Seções da ficha">
          <table className="pat-ab-table">
            <colgroup>
              <col style={{ width: "32%" }} />
              <col />
              <col style={{ width: 40 }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Seção</th>
                <th scope="col">Resumo</th>
                <th scope="col" aria-label="Abrir seção" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <DenseExpandableRow
                  key={row.id}
                  rowKey={row.id}
                  expanded={open === row.id}
                  colSpan={3}
                  onToggle={() => toggle(row.id)}
                  cells={[
                    { key: "secao", content: <strong>{row.label}</strong> },
                    { key: "resumo", content: row.summary, title: row.summary },
                  ]}
                  detail={open === row.id ? <div className="page-stack">{row.content}</div> : null}
                />
              ))}
            </tbody>
          </table>
        </Card>
        <aside aria-label="Liberação e integridade" className="page-stack">
          {releaseBox}
          {sections.integrity}
        </aside>
      </div>
    </div>
  );
}
