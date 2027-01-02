import { AlertTriangle, CalendarClock, Camera, Car, ChevronDown, FileText, Gauge, History, Link2, Lock, Warehouse, type LucideIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { KpiStatCard, kpiRowClass } from "../../../../../components/patterns";
import { Button, Card } from "../../../../../components/ui";
import { declaredEntryText, formatCount, NO_RESTRICTION_TEXT } from "../../processes.adapter";
import {
  activeRestrictions,
  daysInYard,
  LegalRestrictionsCard,
  OperationalProfileCard,
  noReleaseText,
  photosStatus,
  ReleaseChecksCard,
  RequiredSetsCard,
  type ProcessoDossieViewProps,
} from "./processoDossie.shared";

// B-LEG-M01-04 (fatia 04b) — Ficha do processo, aparência única (C, `screen-refs/processo-dossie-3opcoes.reference.html`,
// opção C): blocos com contagens (clicar abre a seção), seções de uma linha que abrem logo abaixo e, ao lado, o que falta
// para liberar e a integridade do registro. B-CONFIGURACOES-USUARIO D1: "Abrir todas" (da A), "Dias no pátio" (da B) e
// trocar de seção guarda o que foi digitado (a seção já aberta fica montada, só escondida).
// EMENDA 04b-M, E-M.3: sem liberação aberta, o quadro DIZ isso; a lista do que falta nunca é montada a partir das seções.

export type DossieSectionId = "restricoes" | "perfil" | "ident" | "custodia" | "vistoria" | "docs" | "liberacao" | "linha";

/** O detalhe já aberto fica montado para conservar o rascunho. */
function SectionRow({ id, icon: Icon, label, summary, open, visited, onToggle, children }: { readonly id: DossieSectionId; readonly icon: LucideIcon; readonly label: string; readonly summary: string; readonly open: boolean; readonly visited: boolean; readonly onToggle: () => void; readonly children: ReactNode }) {
  const opener = useRef<HTMLButtonElement>(null);
  const detailId = useId();
  const onEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || !open) return;
    event.preventDefault();
    event.stopPropagation();
    opener.current?.focus();
    onToggle();
  };

  return (
    <>
      <button
        ref={opener}
        type="button"
        className="pat-ab-row dossie-secoes__linha"
        aria-expanded={open}
        aria-controls={visited ? detailId : undefined}
        data-row-key={id}
        onClick={onToggle}
        onKeyDown={onEscape}
      >
        <span className="ficha-secoes__nome" title={label}><Icon size={15} aria-hidden="true" />{label}</span>
        <span title={summary}>{summary}</span>
        <span className="pat-chevron-icon" aria-hidden="true"><ChevronDown size={15} /></span>
      </button>
      {visited ? (
        <div id={detailId} className="pat-ab-detail-row dossie-secoes__detalhe" hidden={!open} onKeyDown={onEscape}>
          <div className="page-stack">{children}</div>
        </div>
      ) : null}
    </>
  );
}

export function ProcessoDossieViewC(props: ProcessoDossieViewProps) {
  const { process, header, banners, sections, inspection, release, releaseFailed, documentsCount, initialSection, now, restrictionsAction } = props;
  const first: DossieSectionId = initialSection === "vistoria" || initialSection === "custodia" ? initialSection : "restricoes";
  const [open, setOpen] = useState<ReadonlySet<DossieSectionId>>(() => new Set([first]));
  const [visited, setVisited] = useState<ReadonlySet<DossieSectionId>>(() => new Set([first]));
  const active = activeRestrictions(process, now);
  const days = daysInYard(process, now);
  const declaredEntry = declaredEntryText(process);
  const photoStatus = photosStatus(inspection);
  const noRequiredPhotos = inspection?.requiredSets.length === 0;
  const show = (ids: readonly DossieSectionId[]) => {
    setOpen(new Set(ids));
    props.onOpenSections?.(ids);
    setVisited((current) => new Set([...current, ...ids]));
  };
  // Uma seção por vez; com várias abertas ("Abrir todas"), a linha só fecha ou abre a si mesma.
  const toggle = (id: DossieSectionId) => {
    if (open.has(id)) show([...open].filter((item) => item !== id));
    else show(open.size > 1 ? [...open, id] : [id]);
  };
  const only = (id: DossieSectionId) => show([id]);
  const isOnly = (id: DossieSectionId) => open.size === 1 && open.has(id);

  const rows: readonly { readonly id: DossieSectionId; readonly icon: LucideIcon; readonly label: string; readonly summary: string; readonly content: ReactNode }[] = [
    {
      id: "restricoes",
      icon: AlertTriangle,
      label: "Restrições legais",
      summary: active.length > 0 ? `${active.length} ${active.length === 1 ? "ativa" : "ativas"}: ${active.map((item) => item.typeLabel).join(", ")}` : NO_RESTRICTION_TEXT,
      content: <LegalRestrictionsCard process={process} now={now} action={restrictionsAction} />,
    },
    {
      id: "perfil",
      icon: Gauge,
      label: "Perfil operacional",
      summary: process.operationalProfile?.removalPlatformType ?? "Km, plataforma e valor declarado",
      content: <OperationalProfileCard profile={process.operationalProfile} />,
    },
    { id: "ident", icon: Car, label: "Identificação", summary: [process.vehicleBrand, process.vehicleModel, process.vehicleColor].filter(Boolean).join(" · ") || "Dados do veículo", content: sections.identity },
    {
      id: "custodia",
      icon: Warehouse,
      label: "Custódia e vaga",
      summary: days === null ? declaredEntry ?? "Sem data de entrada" : `${days} dia(s) no pátio`,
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
      icon: Camera,
      label: "Vistoria e fotos",
      summary: noRequiredPhotos ? photoStatus : `Fotos obrigatórias: ${photoStatus}`,
      content: (
        <>
          <RequiredSetsCard inspection={inspection} />
          {sections.inspection}
        </>
      ),
    },
    { id: "docs", icon: FileText, label: "Documentos", summary: `${formatCount(documentsCount)} ofício(s) recebido(s)`, content: sections.documents },
    {
      id: "liberacao",
      icon: Lock,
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
    { id: "linha", icon: History, label: "Linha do tempo", summary: `${process.custodySeqHead} ${process.custodySeqHead === 1 ? "evento encadeado" : "eventos encadeados"}`, content: sections.timeline },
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
        <KpiStatCard icon={AlertTriangle} iconColor="var(--color-status-escalated)" iconBg="var(--surface-panel-muted)" value={active.length} label="Restrições ativas" hint="registradas no sistema" onClick={() => only("restricoes")} pressed={isOnly("restricoes")} />
        <KpiStatCard icon={CalendarClock} iconColor="var(--color-status-info)" iconBg="var(--surface-panel-muted)" value={days === null ? "—" : days} label="Dias no pátio" hint={declaredEntry ?? "desde a entrada"} onClick={() => only("custodia")} pressed={isOnly("custodia")} />
        <KpiStatCard
          icon={Camera}
          iconColor={inspection?.complete ? "var(--color-status-success)" : "var(--color-status-warning)"}
          iconBg="var(--surface-panel-muted)"
          value={noRequiredPhotos ? "—" : photoStatus}
          label="Fotos obrigatórias"
          hint={noRequiredPhotos ? photoStatus : "situação da vistoria de recepção"}
          onClick={() => only("vistoria")}
          pressed={isOnly("vistoria")}
        />
        <KpiStatCard icon={FileText} iconColor="var(--color-status-info)" iconBg="var(--surface-panel-muted)" value={formatCount(documentsCount)} label="Ofícios recebidos" hint="ofícios não anulados" onClick={() => only("docs")} pressed={isOnly("docs")} />
      </div>

      {sections.vehicleLookup}
      {sections.cte}
      <div className="page-stack dossie-sections">
        <section className="ui-card ficha-secoes" aria-label="Seções da ficha">
          <div className="ficha-secoes__barra">
            <Button type="button" size="sm" variant="ghost" onClick={() => show(open.size === rows.length ? [] : rows.map((row) => row.id))}>
              {open.size === rows.length ? "Fechar todas" : "Abrir todas"}
            </Button>
          </div>
          <div className="dossie-secoes">
            {rows.map((row) => (
              <SectionRow key={row.id} id={row.id} icon={row.icon} label={row.label} summary={row.summary} open={open.has(row.id)} visited={visited.has(row.id)} onToggle={() => toggle(row.id)}>
                {row.content}
              </SectionRow>
            ))}
          </div>
        </section>
        <aside aria-label="Liberação e integridade" className="dossie-section-summary">
          {releaseBox}
          {sections.integrity}
          <div className="pat-kpi-row pat-kpi-row--auto">
            <KpiStatCard icon={Link2} iconColor="var(--color-status-audit)" iconBg="var(--surface-panel-muted)" value={process.custodySeqHead} label="Eventos encadeados" hint="registro de custódia" onClick={() => only("linha")} pressed={isOnly("linha")} />
          </div>
        </aside>
      </div>
      <details className="processos-more">
        <summary>Integridade da custódia</summary>
        <div className={`${kpiRowClass(2)} removals-summary`}>
          <KpiStatCard icon={Link2} iconColor="var(--color-status-audit)" iconBg="var(--surface-panel-muted)" value={process.custodySeqHead} label="Eventos encadeados" hint="registro de custódia" onClick={() => only("linha")} pressed={isOnly("linha")} />
        </div>
      </details>
      {sections.fiscal && visited.has("liberacao") ? (
        <div hidden={!open.has("liberacao")}>
          <div className="page-stack">{sections.fiscal}</div>
        </div>
      ) : null}
    </div>
  );
}
