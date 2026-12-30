import { AlertTriangle, Ban, Check, History, Layers, Lock, X } from "lucide-react";

import { DenseExpandableRow } from "../../../components/dense-list";
import { KpiStatCard } from "../../../components/patterns/KpiStatCard";
import {
  activeRunsPhrase,
  componentHelpText,
  differencesPhrase,
  editorClock,
  editorLockPanelSub,
} from "../checklist-editor.model";
import type { ChecklistDraftDifference, ChecklistEditorComponent, ChecklistEditorLock } from "../checklist-editor.model";
import { CHECKLIST_STATUS_TONE } from "../checklist-tiles";
import type { TenantChecklist } from "../types";
import { DetailProp } from "../../../components/patterns";

// B-SAN3-22 — as variantes dos estados "campos travados" e "conflito ao salvar" nas aparências B (Analítica) e
// C (Painel de impacto), recriadas da referência aprovada `screen-refs/checklist-editor-estados-3opcoes.reference.html`.
// Só compõem o que já existe: KpiStatCard (.pat-kpi--clickable), .pat-filtro-chip, .pat-ab-table, .ckb-ed-col e
// .ckb-ed-insp-*, as ações do diálogo de conflito (.ckb-ed-modal-btn). A aparência A é a tela de hoje com a faixa
// âmbar e o diálogo — vive na própria página.
//
// Nada fabricado (D-007): a B mostra os números que o servidor dá (vistorias em andamento, versão e data de
// publicação) e a contagem local de campos; a lista de vistorias e o histórico de versões não existem no servidor
// e ficam para o B-CHK-EDITOR-LEITURAS-B (resposta do dono à Q5).

export type EditorLockBlock = "runs" | "versao" | "campos";

/** Selo da versão pela situação real do modelo (E3b-16), nos tons da pílula de situação que a tela já usa. */
const STATUS_TAG_LABEL: Record<TenantChecklist["status"], string> = {
  published: "publicada",
  inactive: "inativo",
  draft: "rascunho",
  archived: "arquivado",
};

/** Tons dos blocos "em uso" e "travado" — tokens do design system (nenhuma cor nova). */
const TONE_IN_USE = {
  bg: "color-mix(in srgb, var(--color-status-warning) 14%, var(--surface-panel))",
  fg: "var(--color-status-warning)",
} as const;
const TONE_LOCKED = { bg: "var(--surface-panel-muted)", fg: "var(--color-status-audit)" } as const;

/** dd/mm (pt-BR) ou vazio. */
function shortDate(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

/** As 5 linhas fixas de "O que muda agora" (E3b-15) — a mesma régua do servidor, em linguagem de negócio. */
export const EDITOR_LOCK_RULES: readonly { readonly item: string; readonly free: boolean }[] = [
  { item: "Nome do checklist, descrição e nomes de seção", free: true },
  { item: "Pergunta e texto de ajuda de cada campo", free: true },
  { item: "Obrigatório, mínimo de fotos, opções, tipos de veículo e de avaria", free: false },
  { item: "Adicionar, remover, reordenar ou duplicar campo", free: false },
  { item: "Tipo do checklist e voltar a rascunho", free: false },
];

/** Opção B — os três blocos clicáveis acima da grade, cada um abre logo abaixo o seu conteúdo. */
export function EditorLockKpis({
  lock,
  checklist,
  fieldCount,
  block,
  onBlock,
}: {
  readonly lock: Extract<ChecklistEditorLock, { kind: "locked" }>;
  readonly checklist: Pick<TenantChecklist, "status" | "version" | "publishedAt">;
  readonly fieldCount: number;
  readonly block: EditorLockBlock | null;
  readonly onBlock: (next: EditorLockBlock | null) => void;
}) {
  const tone = CHECKLIST_STATUS_TONE[checklist.status];
  const tag = { label: STATUS_TAG_LABEL[checklist.status], bg: tone.bg, fg: tone.fg };
  const published = checklist.status === "published";
  const publishedOn = shortDate(checklist.publishedAt);
  const inactive = checklist.status === "inactive";
  const toggle = (next: EditorLockBlock) => onBlock(block === next ? null : next);

  return (
    <div className="b22-faixa">
      <div className="kpi-grid">
        <KpiStatCard
          icon={History}
          iconBg={TONE_IN_USE.bg}
          iconColor={TONE_IN_USE.fg}
          tag={{ label: "em uso", bg: TONE_IN_USE.bg, fg: TONE_IN_USE.fg }}
          value={lock.activeRuns}
          label="Vistorias em andamento"
          hint="usam este checklist agora"
          ariaLabel={`Vistorias em andamento: ${lock.activeRuns}. Mostra por que os campos estão travados`}
          onClick={() => toggle("runs")}
        />
        <KpiStatCard
          icon={Layers}
          iconBg={tag.bg}
          iconColor={tag.fg}
          tag={{ label: tag.label, bg: tag.bg, fg: tag.fg }}
          value={`v${checklist.version}`}
          label={published ? "Versão publicada" : "Versão atual"}
          hint={publishedOn ? `publicada em ${publishedOn}` : "ainda não publicada"}
          ariaLabel={`${published ? "Versão publicada" : "Versão atual"}: v${checklist.version}. Abre o resumo da versão`}
          onClick={() => toggle("versao")}
        />
        <KpiStatCard
          icon={Lock}
          iconBg={TONE_LOCKED.bg}
          iconColor={TONE_LOCKED.fg}
          tag={{ label: "travado", bg: TONE_LOCKED.bg, fg: TONE_LOCKED.fg }}
          value={`${fieldCount} de ${fieldCount}`}
          label="Campos travados"
          hint={inactive ? "checklist inativo; só os textos mudam" : "só os textos podem mudar"}
          ariaLabel={`Campos travados: ${fieldCount} de ${fieldCount}. Abre o que pode e o que não pode mudar agora`}
          onClick={() => toggle("campos")}
        />
      </div>

      {block === "versao" ? (
        <div className="b22-lista">
          <div className="pat-filtro-chip-bar">
            <span className="pat-filtro-chip">
              {published ? "Versão publicada" : "Versão atual"}
              <button type="button" aria-label="Fechar o resumo" onClick={() => onBlock(null)}>
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          </div>
          <div className="pat-ab-detail-cell">
            <div className="pat-ab-detail-grid">
              <div className="pat-ab-detail-col">
                <DetailProp label="Versão">v{checklist.version}</DetailProp>
              </div>
              <div className="pat-ab-detail-col">
                <DetailProp label="Publicada em">{publishedOn || "—"}</DetailProp>
              </div>
              <div className="pat-ab-detail-col">
                <DetailProp label="Enquanto houver vistorias">os campos ficam travados; só os textos mudam</DetailProp>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {block === "campos" ? (
        <div className="b22-lista">
          <div className="pat-filtro-chip-bar">
            <span className="pat-filtro-chip">
              O que muda agora
              <button type="button" aria-label="Tirar o filtro" onClick={() => onBlock(null)}>
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          </div>
          <table className="pat-ab-table">
            <colgroup>
              <col />
              <col className="b22-col-agora" />
              <col style={{ width: 1 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Item</th>
                <th>Agora</th>
                <th aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              {/* Regra fixa de leitura: a linha do padrão, sem detalhe para abrir. */}
              {EDITOR_LOCK_RULES.map((rule) => (
                <DenseExpandableRow
                  key={rule.item}
                  rowKey={rule.item}
                  expandable={false}
                  expanded={false}
                  colSpan={3}
                  onToggle={() => {}}
                  detail={null}
                  cells={[
                    { key: "item", title: rule.item, content: rule.item },
                    {
                      key: "agora",
                      content: (
                        <b style={{ color: rule.free ? "var(--color-status-success)" : "var(--color-status-warning)" }}>
                          {rule.free ? "pode mudar" : "travado"}
                        </b>
                      ),
                    },
                  ]}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

/** Opção C — com a trava, a coluna da direita vira "Em uso agora": a regra, como destravar e os textos do campo. */
export function EditorImpactPanel({
  lock,
  status,
  component,
  frozen,
  canInactivate,
  showFieldTexts = true,
  onInactivate,
  onChangeLabel,
  onChangeHelp,
}: {
  readonly lock: Extract<ChecklistEditorLock, { kind: "locked" }>;
  readonly status: TenantChecklist["status"];
  readonly component: ChecklistEditorComponent | null;
  readonly frozen: boolean;
  readonly canInactivate: boolean;
  readonly showFieldTexts?: boolean;
  readonly onInactivate: () => void;
  readonly onChangeLabel: (label: string) => void;
  readonly onChangeHelp: (help: string) => void;
}) {
  const runs = activeRunsPhrase(lock.activeRuns);
  const theRuns = lock.activeRuns === 1 ? "a vistoria terminar" : `as ${runs.replace(" em andamento", "")} terminarem`;
  const inactive = status === "inactive";

  return (
    <section className="ckb-ed-col">
      <div className="ckb-ed-col-head ckb-ed-col-head--stack">
        <div>
          <div className="ckb-ed-col-title">Em uso agora</div>
          <div className="ckb-ed-col-sub">{editorLockPanelSub(lock)}</div>
        </div>
      </div>
      <div className="ckb-ed-insp-body">
        <ul className="c22-lista">
          <li>
            <Check size={15} aria-hidden="true" style={{ color: "var(--color-status-success)" }} />
            <span>
              Nome do checklist, descrição, nomes de seção, pergunta e texto de ajuda — <strong>podem mudar agora</strong>
            </span>
          </li>
          <li>
            <X size={15} aria-hidden="true" style={{ color: "var(--color-status-warning)" }} />
            <span>Adicionar, remover, reordenar ou duplicar campo</span>
          </li>
          <li>
            <X size={15} aria-hidden="true" style={{ color: "var(--color-status-warning)" }} />
            <span>Obrigatório ou opcional, mínimo e máximo de fotos, opções de resposta, tipos de veículo e de avaria</span>
          </li>
          <li>
            <X size={15} aria-hidden="true" style={{ color: "var(--color-status-warning)" }} />
            <span>Tipo do checklist e voltar a rascunho</span>
          </li>
        </ul>

        <div className="ckb-ed-insp-section">Como mudar os campos</div>
        <p className="ckb-ed-insp-hint">
          {inactive
            ? `O checklist já está inativo: as novas ordens não o usam. Quando ${theRuns}, os campos destravam.`
            : `Inative o modelo: novas ordens deixam de usá-lo e quem está no campo termina. Quando ${theRuns}, os campos destravam.`}
        </p>
        {!inactive && canInactivate ? (
          <div className="c22-acoes">
            <button type="button" className="ckb-ed-btn" onClick={onInactivate}>
              <Ban size={14} aria-hidden="true" />
              Inativar checklist
            </button>
          </div>
        ) : null}

        {showFieldTexts ? (
          <>
            <div className="ckb-ed-insp-section">Textos do campo selecionado</div>
            {component ? (
              <>
                <div className="ckb-ed-group">
                  <label className="ckb-ed-label" htmlFor="ckb-impact-label">
                    Pergunta exibida ao técnico
                  </label>
                  <input
                    id="ckb-impact-label"
                    className="ckb-ed-input"
                    value={component.label}
                    readOnly={frozen}
                    onChange={(event) => onChangeLabel(event.target.value)}
                  />
                </div>
                <div className="ckb-ed-group">
                  <label className="ckb-ed-label" htmlFor="ckb-impact-help">
                    Texto de ajuda <span className="ckb-ed-label-soft">(opcional)</span>
                  </label>
                  <textarea
                    id="ckb-impact-help"
                    className="ckb-ed-textarea"
                    value={componentHelpText(component)}
                    readOnly={frozen}
                    onChange={(event) => onChangeHelp(event.target.value)}
                  />
                </div>
              </>
            ) : (
              <p className="ckb-ed-insp-hint">Clique em um campo do formulário para mudar a pergunta e o texto de ajuda.</p>
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}

/** Opção C no conflito — "Salvo × Seu" na coluna da direita, com as ações do diálogo de hoje. */
export function EditorConflictCompare({
  differences,
  savedAt,
  openedAt,
  onReload,
  onOverwrite,
}: {
  readonly differences: readonly ChecklistDraftDifference[];
  readonly savedAt: string | null;
  readonly openedAt: string | null;
  readonly onReload: () => void;
  /** Ausente no conflito do publicar (não há rascunho a sobrescrever: a saída é recarregar e publicar de novo). */
  readonly onOverwrite?: () => void;
}) {
  const saved = editorClock(savedAt);
  const opened = editorClock(openedAt);
  return (
    <section className="ckb-ed-col">
      <div className="ckb-ed-col-head ckb-ed-col-head--stack">
        <div>
          <div className="ckb-ed-col-title">Outra pessoa alterou este checklist</div>
          <div className="ckb-ed-col-sub">{saved && opened ? `Salvo às ${saved} · você abriu às ${opened}` : "Salvo depois que você abriu"}</div>
        </div>
      </div>
      <div className="ckb-ed-insp-body">
        <EditorConflictDifferenceGrid differences={differences} />
        <p className="ckb-ed-insp-hint">
          {`${differencesPhrase(differences.length)}. Recarregar traz a versão mais recente e descarta as suas alterações não salvas; sobrescrever mantém as suas e substitui as dela.`}
        </p>
        <div className="ckb-ed-modal-actions c22-acoes">
          <button type="button" className="ckb-ed-modal-btn" autoFocus onClick={onReload}>
            Recarregar o checklist
          </button>
          {onOverwrite ? (
            <button type="button" className="ckb-ed-modal-btn ckb-ed-modal-btn--danger" onClick={onOverwrite}>
              Sobrescrever mesmo assim
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export function EditorConflictDifferenceGrid({ differences }: { readonly differences: readonly ChecklistDraftDifference[] }) {
  return (
    <div className="c22-cmp">
      <div className="h">Salvo</div>
      <div className="h">Seu (não salvo)</div>
      {differences.map((row) => (
        <ConflictCells key={row.label} row={row} />
      ))}
    </div>
  );
}

function ConflictCells({ row }: { readonly row: ChecklistDraftDifference }) {
  return (
    <>
      <div className="v dif">
        <b>{row.label}</b>
        <br />
        {row.saved}
      </div>
      <div className="v dif">
        <b>{row.label}</b>
        <br />
        {row.mine}
      </div>
    </>
  );
}

/** Opção B no conflito — a faixa âmbar (a mesma do "Publicar travado") com as ações do diálogo, sem diálogo. */
export function EditorConflictBar({
  differences,
  savedAt,
  openedAt,
  onReload,
  onOverwrite,
}: {
  readonly differences: readonly ChecklistDraftDifference[];
  readonly savedAt: string | null;
  readonly openedAt: string | null;
  readonly onReload: () => void;
  readonly onOverwrite?: () => void;
}) {
  const saved = editorClock(savedAt);
  const opened = editorClock(openedAt);
  const when = saved && opened ? ` às ${saved}, depois que você o abriu (${opened})` : " depois que você o abriu";
  const listed = differences.slice(0, 3).map((row) => row.label).join("; ");
  return (
    <div className="ckb-ed-blockbar" role="alert">
      <AlertTriangle size={16} aria-hidden="true" />
      <span>
        Outra pessoa alterou este checklist{when}. <b>{differencesPhrase(differences.length)}{listed ? ":" : "."}</b>
        {listed ? ` ${listed}${differences.length > 3 ? "; e outras" : ""}.` : ""}
      </span>
      <button type="button" className="ckb-ed-modal-btn" autoFocus onClick={onReload}>
        Recarregar o checklist
      </button>
      {onOverwrite ? (
        <button type="button" className="ckb-ed-modal-btn ckb-ed-modal-btn--danger" onClick={onOverwrite}>
          Sobrescrever mesmo assim
        </button>
      ) : null}
    </div>
  );
}
