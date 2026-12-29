import assert from "node:assert/strict";
import test from "node:test";

// Shim NÃO-destrutivo: só preenche o que faltar, para não sobrescrever um
// window/jsdom já configurado por outros testes no mesmo processo node --test.
const g = globalThis as unknown as {
  window?: { localStorage?: unknown; dispatchEvent?: unknown };
};
g.window ??= {};
g.window.localStorage ??= {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};
g.window.dispatchEvent ??= () => true;

test("apiData desembrulha o envelope { data }", async () => {
  const { apiData } = await import("../src/services/api/client");
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ data: { ok: 1 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    const result = await apiData<{ ok: number }>("/x");
    assert.equal(result.ok, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("apiRequest lança ApiError com status em falha", async () => {
  const { apiRequest, ApiError } = await import("../src/services/api/client");
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response("boom", { status: 500 })) as typeof fetch;
  try {
    await assert.rejects(
      () => apiRequest("/x"),
      (error: unknown) => error instanceof ApiError && error.status === 500,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("ApiError expõe safeMessage sem vazar corpo cru", async () => {
  const { ApiError } = await import("../src/services/api/client");
  const err = new ApiError(409, "Conflito de dados. Recarregue e tente novamente.");
  assert.equal(err.status, 409);
  assert.match(err.safeMessage, /Conflito/);
});

for (const scenario of ["same user and organization", "different user", "different organization", "changes during refresh", "signed out", "parallel writes and another write with the original context"] as const) {
  test(`J1-F6-01 · ${scenario}`, async (t) => {
    const { apiRequest, ApiError } = await import("../src/services/api/client");
    const { clearStoredAuthSession, getStoredAuthSession, setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
    const { mockSession } = await import("../src/mocks/auth/context");

    const previousMode = process.env.VITE_USE_MOCKS;
    process.env.VITE_USE_MOCKS = "false";
    const storage = g.window!.localStorage;
    const entries = new Map<string, string>();
    g.window!.localStorage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    };
    t.after(() => {
      g.window!.localStorage = storage;
      if (previousMode === undefined) delete process.env.VITE_USE_MOCKS;
      else process.env.VITE_USE_MOCKS = previousMode;
    });

    const initial = {
      ...mockSession,
      user: { ...mockSession.user, id: "person-a" },
      tenant: { id: "org-a", name: "A" },
      accessToken: "expired",
      refreshToken: "refresh-a",
    };
    const replacement = {
      ...initial,
      user: { ...initial.user, id: scenario === "different organization" ? "person-a" : "person-b" },
      tenant: scenario === "different organization" ? { id: "org-b", name: "B" } : initial.tenant,
      accessToken: "replacement",
      refreshToken: "refresh-b",
    };
    setStoredAuthSession(initial);

    const attempts: { token: string | null; organization: string | null; body: RequestInit["body"] }[] = [];
    let refreshes = 0;
    const parallel = scenario === "parallel writes and another write with the original context";
    const saved: unknown[] = [];
    let firstSaved!: () => void;
    const firstSave = new Promise<void>((resolve) => { firstSaved = resolve; });
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/auth/refresh")) {
        refreshes++;
        if (scenario === "changes during refresh") setStoredAuthSession(replacement);
        return Response.json({ data: { access_token: "renewed", token_type: "Bearer", expires_in: 3600 } });
      }
      const headers = new Headers(init.headers);
      attempts.push({ token: headers.get("Authorization"), organization: headers.get("X-Screen-Organization"), body: init.body });
      if (parallel) {
        const body = JSON.parse(String(init.body)) as { colorScheme?: string };
        if (headers.get("Authorization") === "Bearer expired") {
          // O 401 da cor só chega depois que o outro pedido já renovou e gravou.
          if (body.colorScheme) await firstSave;
          return new Response(null, { status: 401 });
        }
        assert.equal(headers.get("Authorization"), "Bearer renewed");
        saved.push(body);
        firstSaved();
        return Response.json({ saved: true });
      }
      if (attempts.length > 1) return Response.json({ saved: true });
      if (scenario === "different user" || scenario === "different organization") setStoredAuthSession(replacement);
      if (scenario === "signed out") clearStoredAuthSession();
      return new Response(null, { status: 401 });
    });

    if (parallel) {
      const context = { method: "PATCH", tenantId: initial.tenant.id, token: initial.accessToken } as const;
      const text = { textSize: "large" };
      const color = { colorScheme: "azul" };
      const density = { listDensity: "compact" };
      assert.deepEqual(await Promise.all([
        apiRequest("/me/preferences", { ...context, body: text }),
        apiRequest("/me/preferences", { ...context, body: color }),
      ]), [{ saved: true }, { saved: true }]);
      assert.deepEqual(await apiRequest("/me/preferences", { ...context, body: density }), { saved: true });
      assert.deepEqual(saved, [text, color, density]);
      assert.equal(refreshes, 1);
      assert.equal(attempts.length, 5);
      return;
    }

    const request = apiRequest("/settings", { method: "PATCH", tenantId: "org-a", body: { size: "large" } });
    const firstAttempt = { token: "Bearer expired", organization: "org-a", body: '{"size":"large"}' };
    if (scenario === "same user and organization") {
      assert.deepEqual(await request, { saved: true });
      assert.deepEqual(attempts, [firstAttempt, { ...firstAttempt, token: "Bearer renewed" }]);
      assert.equal(refreshes, 1);
    } else {
      const outcome = await request.catch((error: unknown) => error);
      assert.deepEqual(attempts, [firstAttempt]);
      assert.ok(outcome instanceof ApiError);
      assert.equal(outcome.status, 409);
      assert.equal(outcome.code, "ORGANIZATION_CHANGED");
      assert.equal(outcome.reason, "screen_organization_mismatch");
      assert.equal(getStoredAuthSession()?.accessToken, scenario === "signed out" ? undefined : "replacement");
      assert.equal(refreshes, scenario === "changes during refresh" ? 1 : 0);
    }
  });
}
