import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BACKLOG_TONE,
  CANCEL_IN_REVIEW,
  CHARGE_TONE,
  INVOICE_TONE,
  statementTone,
} from "../src/modules/platform/billing-operations/billing-ops.labels";
import { ALERT_TONE } from "../src/modules/platform/cloud-billing/cloud-billing.labels";
import { withTokenColors } from "./helpers/cores-dos-tokens";

// B-CONFIGURACOES-USUARIO (F8) — módulo dado como pronto entra em READY_MODULES e nunca mais tem cor escrita à mão: nem
// hexadecimal, nem `rgb(`, nem `hsl(`. É o que deixa os esquemas escuros (F9) trocarem o conteúdo pelos tokens. O censo da
// catraca (`tests/padrao-telas-catraca.test.ts`) só vê hexadecimal e só impede de aumentar; aqui o número é zero.

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (file: string) => readFileSync(join(SRC, file), "utf8");
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const PLATFORM = "modules/platform";

export const READY_MODULES = [
  "components",
  "layouts",
  "pages",
  "modules/account",
  "modules/approvals",
  "modules/attachments",
  "modules/audit",
  "modules/billing-report",
  "modules/checklists",
  "modules/context",
  "modules/dashboard",
  "modules/dispatch",
  "modules/events",
  "modules/finance",
  "modules/financial-reports",
  "modules/fleet",
  "modules/group-panel",
  "modules/inventory",
  "modules/legacy-archive",
  "modules/logistics",
  "modules/monthly-authority",
  "modules/navigation",
  "modules/notification-edict",
  "modules/notifications",
  "modules/operations/dispatches",
  "modules/patios",
  "modules/personal-data",
  PLATFORM,
  "modules/process-reports",
  "modules/registry",
  "modules/report-common",
  "modules/sessions",
  "modules/settings",
  "modules/stock-custody",
  "modules/users",
  "modules/work-orders",
] as const;

/** Cor que é DADO ou PAPEL, não aparência: a cor que a pessoa escolhe para a etiqueta e a tinta da folha impressa, que os testes
 *  dos impressos conferem letra a letra com o molde. */
const DATA_COLORS: Readonly<Record<string, readonly string[]>> = {
  "modules/registry/tags/components/TagFormModal.tsx": ["#3b82f6", "#3b82f6"],
  "modules/registry/tags/tags.adapter.ts": ["#3b82f6"],
  "modules/registry/branches/components/BranchLetterhead.tsx": ["#282828"],
  "modules/fleet/damages/components/PrintDamageModal.tsx": ["#000"],
  "modules/fleet/fines/components/PrintFineModal.tsx": ["#000"],
  "modules/fleet/maintenance/components/PrintMaintenanceOrderModal.tsx": ["#000"],
  "modules/finance/commissions/components/PrintRemuneracoesModal.tsx": ["#000", "#000", "#cbd5e1", "#000"],
  "modules/work-orders/components/PrintWorkOrderModal.tsx": ["#000", "#999", "#ddd"],
};

/** Folhas que saem no papel (branco em qualquer esquema) e o desenho do mapa (a biblioteca do mapa não lê token). */
const NOT_SCREEN = [
  "modules/patios/notifications/components/NotificacaoProprietarioDocument.tsx",
  "modules/patios/processes/components/DossiePrintDocument.tsx",
  "modules/patios/processes/components/documents/EntryInspectionSheet.tsx",
  "modules/patios/release/components/ComprovanteLiberacao.tsx",
  "modules/patios/release/components/TermoLiberacaoFolha.tsx",
  "modules/patios/settlement/components/ComprovanteLeilao.tsx",
  "modules/work-orders/map/MapRouteCanvas.tsx",
] as const;

const COLOR_LITERAL = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?)\(/gi;

function filesOf(dir: string): string[] {
  return readdirSync(join(SRC, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(SRC, path)).isDirectory()) return filesOf(path);
    return /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

const FILES = READY_MODULES.flatMap(filesOf).filter((file) => !(NOT_SCREEN as readonly string[]).includes(file));

function looseColors(files: readonly string[]): string[] {
  return files.flatMap((file) => {
    const allowed = [...(DATA_COLORS[file] ?? [])];
    return (withoutComments(read(file)).match(COLOR_LITERAL) ?? [])
      .map((color) => color.toLowerCase())
      .filter((color) => {
        const index = allowed.indexOf(color);
        if (index < 0) return true;
        allowed.splice(index, 1);
        return false;
      })
      .map((color) => `${file}: ${color}`);
  });
}

test("F8: módulo pronto não tem cor escrita à mão", () => {
  for (const file of NOT_SCREEN) assert.match(read(file), new RegExp(COLOR_LITERAL.source, "i"), `exceção que não é mais necessária: ${file}`);
  assert.ok(FILES.length > 900, `arquivos medidos: ${FILES.length}`);
  assert.deepEqual(looseColors(FILES), []);
});

test("F8 Console: módulo pronto não tem cor escrita à mão", () => {
  const files = FILES.filter((file) => file.startsWith(PLATFORM + "/"));
  assert.ok(files.includes(PLATFORM + "/billing-operations/billing-ops.labels.ts"));
  assert.ok(files.includes(PLATFORM + "/cloud-billing/cloud-billing.labels.ts"));
  assert.deepEqual(looseColors(files), []);
});

test("F8 Console: os selos usam tokens de texto e fundo da mesma família", () => {
  const tones = [
    statementTone("open", false),
    statementTone("reopened", false),
    statementTone("paid", false),
    statementTone("cancelled", false),
    statementTone("closed", false),
    statementTone("closed", true),
    ...Object.values(CHARGE_TONE),
    ...Object.values(INVOICE_TONE),
    ...Object.values(BACKLOG_TONE),
    CANCEL_IN_REVIEW,
    ...Object.values(ALERT_TONE),
  ];

  for (const { bg, fg } of tones) {
    const family = /^var\(--tela-(neutro|sucesso|aviso|info|perigo)-fundo\)$/.exec(bg)?.[1];
    assert.ok(family, "Fundo do selo sem token de conteúdo: " + bg);
    const textToken = family === "neutro"
      ? /^var\(--tela-texto(?:-[23])?\)$/
      : new RegExp("^var\\(--tela-" + family + "(?:-forte)?\\)$");
    assert.match(fg, textToken, "Texto do selo incompatível com " + bg + ": " + fg);
    assert.match(withTokenColors(bg), /^#[0-9a-f]{6}$/i);
    assert.match(withTokenColors(fg), /^#[0-9a-f]{6}$/i);
  }
});

test("F8: toda cor de conteúdo e de papel usada nas telas existe no tokens.css", () => {
  const css = withoutComments(read("styles/tokens/tokens.css"));
  const known = new Set([...css.matchAll(/(--(?:tela|impresso)-[a-z0-9-]+)\s*:/g)].map((match) => match[1]));
  assert.ok(known.size >= 40, `tokens conhecidos: ${known.size}`);
  const unknown = (["modules", "components", "layouts", "pages"] as const)
    .flatMap(filesOf)
    .concat("styles/app.css")
    .flatMap((file) => [...read(file).matchAll(/var\((--(?:tela|impresso)-[a-z0-9-]+)/g)].filter((match) => !known.has(match[1])).map((match) => `${file}: ${match[1]}`));
  assert.deepEqual(unknown, []);
});

test("F8.11: Filiais usa o mesmo tom no ícone e no fundo do cartão", () => {
  const page = read("modules/registry/branches/pages/FiliaisPage.tsx");
  const card = read("components/patterns/KpiStatCard.tsx");
  const css = read("styles/tokens/tokens.css");
  // O painel é branco no claro. No F9, o fundo deve acompanhar tanto o painel quanto a cor do ícone.
  assert.match(css, /--surface-panel:\s*#ffffff\s*;/i);
  const tones = [...page.matchAll(/iconColor="var\(--ps-(\w+)\)"\s+iconBg="var\(--ps-(\w+)-fundo\)"/g)];
  assert.ok(tones.length > 0, "cartões com tom de token");
  for (const [, icon, background] of tones) assert.equal(background, icon);
  assert.match(card, /background:\s*iconBg,\s*color:\s*iconColor/);
});

test("F8.11: os estados sobre o mapa de Rastreamento usam cores do tema", () => {
  const css = read("styles/tokens/tokens.css");
  assert.match(css, /--surface-glass-navy-rgb:\s*15 23 34\s*;/);
  assert.match(css, /--text-inverse:\s*#f8fafc\s*;/i);

  const canvas = read("modules/telemetry/components/TrackMapCanvas.tsx");
  const page = read("modules/telemetry/pages/RastreamentoPage.tsx");
  const overlay = canvas.match(/const overlayStyle: CSSProperties = \{([^}]+)\}/)?.[1] ?? "";
  const emptyOverlay = page.match(/const emptyOverlayStyle: CSSProperties = \{([^}]+)\}/)?.[1] ?? "";

  // O aviso do trajeto usa a superfície do painel com a letra do tema: o par muda junto em todo esquema.
  assert.match(overlay, /color: "var\(--text-primary\)"/);
  assert.match(overlay, /background: "color-mix\(in srgb, var\(--surface-panel\) 95%, transparent\)"/);
  assert.match(emptyOverlay, /color: "var\(--text-inverse\)"/, "letra clara sobre o vidro escuro do mapa, em todo esquema");
  assert.match(emptyOverlay, /background: "rgb\(var\(--surface-glass-navy-rgb\) \/ 55%\)"/);
});

/** O que na folha geral fica com cor própria: o desenho do mapa e as peças de vidro escuro sobre ele, a prévia do aparelho no
 *  editor de checklist (sempre escura) e a folha impressa (sempre branca). */
const FIXED_COLOR_RULE = /opmap|-print|operations-map|erp-map|checklist-runtime-damage|\.ckb-pv-|^\d+%|^\.b-(?:urgente|alta|media|baixa)\b/;

test("F8: a folha geral não tem cor escrita à mão fora do mapa, da prévia do aparelho e do papel", () => {
  const rules = [...withoutComments(read("styles/app.css")).matchAll(/([^{};]*)\{([^{}]*)\}/g)].map((match) => [match[1].replace(/\s+/g, " ").trim(), match[2]] as const);
  assert.ok(rules.length > 1500, `regras medidas: ${rules.length}`);
  assert.ok(rules.some(([selector, body]) => FIXED_COLOR_RULE.test(selector) && new RegExp(COLOR_LITERAL.source, "i").test(body)), "exceção que não é mais necessária");
  const loose = rules.flatMap(([selector, body]) => (FIXED_COLOR_RULE.test(selector) ? [] : (body.match(COLOR_LITERAL) ?? []).map((color) => `${selector}: ${color}`)));
  assert.deepEqual(loose, []);
});
