import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { StatePanel, StatePanelAction } from "../../../components/patterns";
import { Modal, Skeleton } from "../../../components/ui";
import { listAvailableChecklists } from "../checklist-runtime.service";
import { isCollectionTemplateType } from "../checklist-collection";
import { checklistTypeLabel } from "../checklist.constants";
import type { ChecklistApiContext, ChecklistAvailableItem } from "../types";

/** "Iniciar": escolhe o checklist publicado e segue para o início que já existe. */
export function StartChecklistModal({
  context,
  open,
  onClose,
  canCreate,
  canExecuteCollection,
}: {
  readonly context: ChecklistApiContext;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly canCreate: boolean;
  readonly canExecuteCollection: boolean;
}) {
  const navigate = useNavigate();
  const [items, setItems] = useState<readonly ChecklistAvailableItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setFailed(false);
    setItems(null);
    try {
      const available = await listAvailableChecklists(context);
      if (request.current !== id) return;
      setItems(available.filter((item) => isCollectionTemplateType(item.type) ? canExecuteCollection : canCreate));
    } catch {
      if (request.current === id) setFailed(true);
    }
  }, [context, canCreate, canExecuteCollection]);

  useEffect(() => {
    if (open) void load();
    return () => { request.current += 1; };
  }, [open, load]);

  return (
    <Modal title="Iniciar vistoria" open={open} onClose={onClose} size="lg">
      {failed ? (
        <StatePanel tone="error" embedded title="Falha ao carregar checklists" detail="Não foi possível carregar os checklists publicados." actions={<StatePanelAction label="Tentar de novo" onClick={() => void load()} />} />
      ) : !items ? (
        <Skeleton lines={4} />
      ) : items.length === 0 ? (
        <StatePanel tone="empty" embedded title="Nenhum checklist publicado" detail="Publique um checklist na aba Montagem para poder iniciar a vistoria." />
      ) : (
        <ul className="ckl-start" aria-label="Checklists publicados">
          {items.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => navigate(`/operations/checklists/${encodeURIComponent(item.id)}/run`)}>
                <strong>{item.name}</strong>
                <span>{`${checklistTypeLabel[item.type] ?? "Checklist"} · ${item.components.length} ${item.components.length === 1 ? "campo" : "campos"}`}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
