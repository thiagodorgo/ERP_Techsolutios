const queues = new Map<string, Promise<void>>();

export async function withFinancialMemoryTenantMutex<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  const previous = queues.get(tenantId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate);
  queues.set(tenantId, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (queues.get(tenantId) === tail) queues.delete(tenantId);
  }
}
