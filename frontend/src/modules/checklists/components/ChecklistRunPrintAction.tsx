import { Printer } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "../../../components/ui";
import { decodeImageInBrowser } from "../../../lib/imagem-decodificada";
import { FinancePrintPortal } from "../../finance/accounts/FinancePrintPortal";
import { loadIssuingLogo } from "../../registry/branches/useIssuingBranch";
import { downloadChecklistAttachment, revokeChecklistAttachmentDownloadUrl } from "../checklist-attachments.service";
import { getRunPrint, runPrintImageIds, type RunPrint } from "../run-print";
import type { ChecklistApiContext } from "../types";
import { ChecklistRunPrintSheet } from "./ChecklistRunPrintSheet";

type Sheet = { readonly print: RunPrint; readonly images: ReadonlyMap<string, string>; readonly logoUrl: string | null };

/** Lê a folha e só devolve depois que cada imagem está pronta para o papel; a que não vier sai marcada como indisponível. */
async function loadSheet(context: ChecklistApiContext, runId: string): Promise<Sheet> {
  const print = await getRunPrint(context, runId);
  const images = new Map<string, string>();
  const [logo] = await Promise.all([
    print.letterhead.yardId ? loadIssuingLogo(context, print.letterhead.yardId) : null,
    ...runPrintImageIds(print).map(async (id) => {
      let url: string | undefined;
      try {
        url = (await downloadChecklistAttachment(context, runId, id)).objectUrl;
        await decodeImageInBrowser(url);
        images.set(id, url);
      } catch {
        if (url) revokeChecklistAttachmentDownloadUrl(url);
      }
    }),
  ]);
  return { print, images, logoUrl: logo?.status === "ready" ? logo.logoUrl : null };
}

function releaseSheet({ images, logoUrl }: Sheet) {
  for (const url of images.values()) revokeChecklistAttachmentDownloadUrl(url);
  if (logoUrl) revokeChecklistAttachmentDownloadUrl(logoUrl);
}

export function ChecklistRunPrintAction({ context, runId, size }: { readonly context: ChecklistApiContext; readonly runId: string; readonly size?: "sm" }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => (sheet ? () => releaseSheet(sheet) : undefined), [sheet]);
  const done = useCallback(() => setSheet(null), []);

  async function prepare() {
    setBusy(true);
    setFailed(false);
    try {
      const next = await loadSheet(context, runId);
      if (alive.current) setSheet(next);
      else releaseSheet(next);
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" size={size} variant="secondary" disabled={busy || sheet !== null} onClick={() => void prepare()}>
        <Printer size={size ? 14 : 16} aria-hidden />
        {busy ? "Preparando…" : "Imprimir vistoria"}
      </Button>
      {failed ? <span className="ckl-muted" role="alert">Não foi possível preparar a impressão. Tente de novo.</span> : null}
      {sheet ? (
        <FinancePrintPortal name="vistoria" margin="0" onDone={done}>
          <ChecklistRunPrintSheet {...sheet} />
        </FinancePrintPortal>
      ) : null}
    </>
  );
}
