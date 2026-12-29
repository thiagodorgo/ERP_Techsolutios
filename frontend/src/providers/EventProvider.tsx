import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import type { CommandEnvelope, DomainEvent } from "../modules/events/types";
import { eventBus } from "../services/realtime/eventBus";
import { createPollingClient, createSseEndpointUrl } from "../services/realtime/pollingClient";
import { useAuth } from "./AuthProvider";
import { useTenantContext } from "./TenantProvider";

type EventContextValue = {
  events: DomainEvent[];
  commands: CommandEnvelope[];
  enqueueCommand: (command: CommandEnvelope) => void;
  sseEndpoint: string | null;
};

const EventContext = createContext<EventContextValue | null>(null);

export function EventProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const scope = session && activeContext
    ? JSON.stringify([session.user.id, activeContext.tenantId, activeContext.branchId])
    : null;
  const [recent, setRecent] = useState<{ scope: string; events: DomainEvent[] } | null>(null);
  const [commands, setCommands] = useState<CommandEnvelope[]>([]);

  useEffect(() => {
    setRecent(null);
    if (!scope) return;

    const unsubscribe = eventBus.subscribe((event) => {
      setRecent((current) => ({
        scope,
        events: [event, ...(current?.scope === scope ? current.events : [])].slice(0, 20),
      }));
    });
    const stopPolling = createPollingClient().start((event) => eventBus.publish(event));
    return () => {
      stopPolling();
      unsubscribe();
    };
  }, [scope]);

  const value = useMemo<EventContextValue>(
    () => ({
      events: recent?.scope === scope ? recent.events : [],
      commands,
      enqueueCommand(command) {
        eventBus.enqueueCommand(command);
        setCommands(eventBus.listCommands());
      },
      sseEndpoint: activeContext ? createSseEndpointUrl(activeContext.tenantId, activeContext.branchId) : null,
    }),
    [activeContext, commands, recent, scope],
  );

  return <EventContext.Provider value={value}>{children}</EventContext.Provider>;
}

export function useEvents() {
  const context = useContext(EventContext);
  if (!context) throw new Error("useEvents must be used within EventProvider");
  return context;
}
