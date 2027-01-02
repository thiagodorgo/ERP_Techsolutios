import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button, Modal } from "../../../../components/ui";

export function DispatchActionDialog({
  title, close, issue, children, submit, submitLabel, busyLabel, blocked, landscape = false,
}: {
  readonly title: string;
  readonly close: () => void;
  readonly issue: ReactNode;
  readonly children: ReactNode;
  readonly submit: () => Promise<void>;
  readonly submitLabel: string;
  readonly busyLabel: string;
  readonly blocked: boolean;
  readonly landscape?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const formId = useId();
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const dialog = form.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const before = document.activeElement;
    type Control = HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const focusable = () => Array.from(dialog.querySelectorAll<Control>("button, input, select, textarea"))
      .filter((element) => !element.disabled && !element.closest("fieldset[disabled]") && element.tabIndex >= 0);
    const closeButton = dialog.querySelector<HTMLElement>('header button');
    (focusable().find((element) => element !== closeButton) ?? closeButton)?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!sending.current) closeRef.current();
      }
      if (event.key !== "Tab") return;
      const controls = focusable();
      const first = controls[0];
      const last = controls.at(-1);
      const active = document.activeElement;
      if (!first || !last || (dialog.contains(active) && active !== (event.shiftKey ? first : last))) return;
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (before?.isConnected && "focus" in before && typeof before.focus === "function") before.focus();
    };
  }, []);

  const requestClose = () => {
    if (!sending.current) close();
  };

  async function save() {
    if (blocked || sending.current) return;
    sending.current = true;
    setSaving(true);
    try {
      await submit();
    } catch {
      // A página apresenta a recusa e conserva os campos da tentativa.
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal open size={landscape ? "landscape" : "lg"} title={title} onClose={requestClose}
      footer={<div className="dispatch-action-dialog__footer">
        <Button type="button" variant="secondary" onClick={requestClose} disabled={saving}>Voltar</Button>
        <Button type="submit" form={formId} onClick={(event) => { event.preventDefault(); void save(); }} disabled={blocked || saving}>{saving ? busyLabel : submitLabel}</Button>
      </div>}>
      <form ref={form} id={formId} className="dispatch-action-dialog" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {issue}
        <fieldset className="dispatch-action-fields" disabled={saving}>
          {children}
        </fieldset>
      </form>
    </Modal>
  );
}
