import { useEffect, useRef, useState } from "react";

import { apiData } from "../../../services/api/client";
import { PersonalDataDialog } from "../../personal-data/components/PersonalDataDialog";
import { formatDeadline, readPersonalData, type PersonalDataPending, type PersonalValues } from "../../personal-data/personal-data";
import { describeFailure } from "../../personal-data/personal-data.errors";
import type { UsersApiContext } from "../users.types";

type ManagedPending = PersonalDataPending & { readonly editavelSemLogin: boolean };

async function readStatus(context: UsersApiContext, userId: string, signal: AbortSignal): Promise<ManagedPending | null> {
  const rows = await apiData<Array<{ userId: string; editavelSemLogin?: boolean }>>("/users/personal-data-status", { ...context, signal });
  const row = rows.find((status) => status.userId === userId);
  const pending = readPersonalData(row);
  return pending && { ...pending, editavelSemLogin: row?.editavelSemLogin === true };
}

export function ManagedPersonalData({ context, userId, now, onSaved }: {
  readonly context: UsersApiContext;
  readonly userId: string;
  readonly now: Date;
  readonly onSaved: () => unknown;
}) {
  const lifetime = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<ManagedPending | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const [target, setTarget] = useState<{ name: string; email: string } | null>(null);
  const path = `/users/${encodeURIComponent(userId)}`;

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setPending(null);
    setTarget(null);
    setLoadFailed(false);
    setOpening(false);
    void readStatus(context, userId, controller.signal).then((status) => {
      if (!controller.signal.aborted) setPending(status);
    }, () => {
      if (!controller.signal.aborted) setLoadFailed(true);
    });
    return () => controller.abort();
  }, [context, userId]);

  async function open() {
    const signal = lifetime.current?.signal;
    if (!signal || opening) return;
    setOpening(true);
    setLoadFailed(false);
    try {
      const status = await readStatus(context, userId, signal);
      signal.throwIfAborted();
      setPending(status);
      if (!status?.editavelSemLogin) return;
      const detail = await apiData<{ name: string; email: string }>(path, { ...context, signal });
      signal.throwIfAborted();
      setTarget(detail);
    } catch {
      if (!signal.aborted) setLoadFailed(true);
    } finally {
      if (!signal.aborted) setOpening(false);
    }
  }

  async function save(patch: PersonalValues) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return null;
    try {
      await apiData(`${path}/personal-data`, { ...context, signal, method: "PATCH", body: patch });
    } catch (error) {
      return signal.aborted ? null : describeFailure(error);
    }
    if (signal.aborted) return null;
    try {
      const status = await readStatus(context, userId, signal);
      signal.throwIfAborted();
      setPending(status);
      if (!status?.editavelSemLogin) setTarget(null);
    } catch {
      if (!signal.aborted) {
        setPending(null);
        setTarget(null);
        setLoadFailed(true);
      }
    }
    if (!signal.aborted) void onSaved();
    return null;
  }

  const minutes = pending?.prazoEm ? Math.max(0, Math.ceil((Date.parse(pending.prazoEm) - now.getTime()) / 60_000)) : null;
  return (
    <>
      {pending ? (
        <span className="pat-ab-detail-note">
          {pending.bloqueado ? "Prazo encerrado" : minutes === null ? "Aguardando primeiro login"
            : `Restam ${Math.floor(minutes / 60)}h ${minutes % 60}min`}
          {pending.prazoEm ? ` · ${formatDeadline(pending.prazoEm)}` : ""}
        </span>
      ) : null}
      {loadFailed ? <span className="pat-ab-detail-note" role="alert">Não foi possível consultar os dados pendentes.</span> : null}
      {pending?.editavelSemLogin === true ? (
        <button type="button" className="pat-btn" disabled={opening} onClick={() => void open()}>Completar dados pessoais</button>
      ) : null}
      {target && pending?.editavelSemLogin === true ? (
        <PersonalDataDialog
          managedUserName={target.name}
          pending={pending}
          initial={target}
          onSubmit={save}
          onDefer={() => setTarget(null)}
        />
      ) : null}
    </>
  );
}
