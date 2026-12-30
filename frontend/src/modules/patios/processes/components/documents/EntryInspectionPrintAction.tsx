import { Printer } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Alert, Button, Modal, Select, Skeleton } from "../../../../../components/ui";
import { decodeImageInBrowser } from "../../../../registry/branches/useIssuingBranch";
import {
  getEntryInspectionTerm, issueEntryInspectionTerm, listEntryTerms, loadEntryTermImage,
  type EntryInspectionIssue, type EntryTermVersion,
} from "../../entry-inspection-print.service";
import { formatDateTime } from "../../processes.adapter";
import type { ProcessesApiContext } from "../../processes.types";
import { EntryInspectionSheet, entryInspectionImageSlots, PAPER_CSS } from "./EntryInspectionSheet";

const TITLE = "Termo de vistoria de entrada";
const versionKey = ({ documentId, version }: EntryTermVersion) => `${documentId}:${version}`;

type AllowedProps = {
  readonly context: ProcessesApiContext;
  readonly processId: string;
  readonly completed: boolean;
};

export function EntryInspectionPrintAction({ context, processId, completed }: Omit<AllowedProps, "context"> & { readonly context?: ProcessesApiContext }) {
  const permissions = context?.permissions;
  if (!completed || !context || !permissions?.includes("impound:read") || !permissions.includes("impound:inspect") ||
      !permissions.includes("screen:patios:termos:imprimir")) return null;
  return <EntryInspectionAction key={JSON.stringify([context.tenantId, processId])} context={context} processId={processId} />;
}

function EntryInspectionAction({ context, processId }: Omit<AllowedProps, "completed">) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Printer size={14} aria-hidden /> {TITLE}
      </Button>
      {open ? <EntryInspectionWindow context={context} processId={processId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

type Load<T> = { readonly status: "loading" | "error" } | { readonly status: "ready"; readonly data: T };
type Images = ReadonlyMap<string, string>;

function EntryInspectionWindow({ context, processId, onClose }: Omit<AllowedProps, "completed"> & { readonly onClose: () => void }) {
  const [history, setHistory] = useState<Load<readonly EntryTermVersion[]>>({ status: "loading" });
  const [selectedKey, setSelectedKey] = useState("");
  const [preview, setPreview] = useState<Load<EntryInspectionIssue> | null>(null);
  const [issued, setIssued] = useState<EntryInspectionIssue | null>(null);
  const [media, setMedia] = useState<Load<Images> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [retryMedia, setRetryMedia] = useState(0);
  const writing = useRef(false);
  const dialogContent = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  const toPrint = useRef<string | null>(null);
  const mounted = useRef(false);
  const selected = history.status === "ready" ? history.data.find((row) => versionKey(row) === selectedKey) : undefined;

  useEffect(() => {
    mounted.current = true;
    const dialog = dialogContent.current?.closest<HTMLElement>('[role="dialog"]');
    const opener = document.activeElement as HTMLElement | null;
    const title = dialog?.querySelector("h2");
    title?.setAttribute("id", titleId);
    dialog?.setAttribute("aria-labelledby", titleId);
    const controls = () => Array.from(dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), select:not([disabled]), [href], [tabindex="0"]',
    ) ?? []);
    controls()[0]?.focus();
    const keepFocus = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !writing.current) {
        event.preventDefault();
        event.stopPropagation();
        close.current();
      }
      if (event.key !== "Tab") return;
      const list = controls();
      const first = list[0];
      const last = list.at(-1);
      if (event.shiftKey && (document.activeElement === first || !dialog?.contains(document.activeElement))) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog?.contains(document.activeElement))) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", keepFocus);
    return () => {
      mounted.current = false;
      document.removeEventListener("keydown", keepFocus);
      opener?.focus();
    };
  }, [titleId]);

  useEffect(() => {
    const abort = new AbortController();
    setHistory({ status: "loading" });
    listEntryTerms(context, processId, abort.signal).then(
      (data) => { if (!abort.signal.aborted) setHistory({ status: "ready", data }); },
      () => { if (!abort.signal.aborted) setHistory({ status: "error" }); },
    );
    return () => abort.abort();
  }, [context, processId, reload]);

  useEffect(() => {
    if (!selected || issued) return;
    const abort = new AbortController();
    setPreview({ status: "loading" });
    getEntryInspectionTerm(context, processId, selected, abort.signal).then(
      (data) => { if (!abort.signal.aborted) setPreview({ status: "ready", data }); },
      () => { if (!abort.signal.aborted) setPreview({ status: "error" }); },
    );
    return () => abort.abort();
  }, [selected, issued, context, processId]);

  useEffect(() => {
    if (!issued) return;
    const abort = new AbortController();
    const urls = new Map<string, string>();
    setMedia({ status: "loading" });
    const read = async () => {
      for (const slot of entryInspectionImageSlots(issued.print)) {
        const blob = await loadEntryTermImage(context, processId, issued, slot, abort.signal);
        if (abort.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        urls.set(slot, url);
        await decodeImageInBrowser(url);
        if (abort.signal.aborted) return;
      }
      setMedia({ status: "ready", data: urls });
    };
    void read().catch(() => { if (!abort.signal.aborted) setMedia({ status: "error" }); });
    return () => {
      abort.abort();
      for (const url of urls.values()) URL.revokeObjectURL(url);
    };
  }, [issued, context, processId, retryMedia]);

  useEffect(() => {
    if (!issued || media?.status !== "ready" || toPrint.current !== versionKey(issued)) return;
    toPrint.current = null;
    document.body.setAttribute("data-entry-print", "");
    try {
      window.print();
    } finally {
      document.body.removeAttribute("data-entry-print");
    }
  }, [issued, media]);

  async function print() {
    if (writing.current || history.status !== "ready" || issued || (selectedKey && (!selected || preview?.status !== "ready"))) return;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await issueEntryInspectionTerm(context, processId, selected);
      if (!mounted.current) return;
      toPrint.current = versionKey(result);
      setIssued(result);
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error && cause.message.includes("Confira o histórico")
        ? cause.message : "Não foi possível confirmar o registro da impressão. Atualize os termos antes de tentar novamente.");
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const paper = issued ?? (selected && preview?.status === "ready" && versionKey(preview.data) === selectedKey ? preview.data : null);
  const photos = media?.status === "ready" ? media.data : new Map<string, string>();
  return (
    <Modal title={TITLE} open size="lg" onClose={busy ? undefined : onClose}>
      <style>{PAPER_CSS}</style>
      <div className="entry-inspection-dialog" ref={dialogContent}>
        <div className="entry-inspection-dialog__options">
          {history.status === "loading" ? <Skeleton lines={2} /> : null}
          {history.status === "error" ? (
            <Alert tone="danger" title="Não foi possível ler os termos">
              <Button type="button" size="sm" variant="secondary" onClick={() => setReload((value) => value + 1)}>Tentar de novo</Button>
            </Alert>
          ) : null}
          {history.status === "ready" ? (
            <>
              <label htmlFor="entry-inspection-version">Emissão</label>
              <Select id="entry-inspection-version" value={selectedKey} disabled={busy || issued !== null} onChange={(event) => {
                setSelectedKey(event.currentTarget.value); setPreview(null); setError(null);
              }}>
                <option value="">Emitir novo termo</option>
                {history.data.map((row) => (
                  <option key={versionKey(row)} value={versionKey(row)}>{`${formatDateTime(row.issuedAt)} · versão ${row.version}`}</option>
                ))}
              </Select>
            </>
          ) : null}
          {preview?.status === "error" ? <Alert title="A folha desta versão está indisponível" tone="danger">Escolha outra emissão.</Alert> : null}
          {error ? (
            <Alert title="Confira o histórico de termos" tone="warning">
              <span>{error}</span>
              <Button type="button" size="sm" variant="secondary" onClick={() => {
                setError(null);
                setSelectedKey("");
                setPreview(null);
                setReload((value) => value + 1);
              }}>Atualizar termos</Button>
            </Alert>
          ) : null}
          {issued ? <p role="status">Impressão registrada para a versão {issued.version}.</p> : null}
          {media?.status === "loading" ? <p role="status">Carregando as imagens do termo…</p> : null}
          {media?.status === "error" ? (
            <Alert title="Não foi possível carregar todas as imagens" tone="danger">
              <Button type="button" size="sm" variant="secondary" onClick={() => setRetryMedia((value) => value + 1)}>Carregar as imagens de novo</Button>
            </Alert>
          ) : null}
        </div>
        <div className="entry-inspection-dialog__preview">
          {paper ? <EntryInspectionSheet print={paper.print} images={photos} /> : null}
          {!paper && preview?.status !== "error" ? (
            <p>{selected ? "Carregando a folha selecionada…" : "A folha usa os dados da última vistoria de entrada concluída."}</p>
          ) : null}
        </div>
      </div>
      <footer className="entry-inspection-dialog__actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Fechar</Button>
        {issued ? null : <Button type="button" disabled={busy || Boolean(error) || history.status !== "ready" ||
          Boolean(selectedKey && (!paper || preview?.status !== "ready"))} onClick={() => void print()}>
          <Printer size={14} aria-hidden /> {busy ? "Registrando…" : "Imprimir"}
        </Button>}
      </footer>
      {issued && media?.status === "ready" ? createPortal(
        <div data-entry-print-outlet="" aria-hidden="true"><EntryInspectionSheet print={issued.print} images={media.data} identity /></div>, document.body,
      ) : null}
    </Modal>
  );
}
