import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  AxiosError,
  AxiosHeaders,
  type AxiosInstance,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from "axios";
import { ApiClient, getApiErrorDetails, getApiErrorMessage } from "./api";
import {
  getAccessToken,
  setAccessToken,
  clearAccessToken,
  resetSessionChanged,
} from "./session";

type Adapter = (
  config: InternalAxiosRequestConfig
) => Promise<AxiosResponse>;

function canonicalUnexpectedError(requestId: string) {
  return {
    code: "INTERNAL_SERVER_ERROR",
    message: "Internal server error",
    requestId,
  };
}

function baseConfig(
  url?: string
): InternalAxiosRequestConfig {
  return {
    url,
    headers: new AxiosHeaders(),
  } as InternalAxiosRequestConfig;
}

function okResponse(
  config: InternalAxiosRequestConfig = baseConfig(),
  data: unknown = {}
): AxiosResponse {
  return { status: 200, statusText: "OK", data, headers: {}, config };
}

function error401(config: InternalAxiosRequestConfig): AxiosError {
  const response = {
    status: 401,
    statusText: "Unauthorized",
    data: {},
    headers: {},
    config,
  } as AxiosResponse;
  return new AxiosError(
    "Request failed with status code 401",
    AxiosError.ERR_BAD_RESPONSE,
    config,
    {},
    response
  );
}

/**
 * A synthetic but structurally real access token: the client reads the claims
 * the backend signs, without ever involving a JWT library or a live service.
 */
function accessToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(claims)}.signature`;
}

describe("ApiClient interceptors - in-memory session + refresh flow (issue #48 slice C2)", () => {
  let adapter: ReturnType<typeof vi.fn<Adapter>>;
  let onSessionExpired: ReturnType<typeof vi.fn<() => void>>;
  let axiosInstance: AxiosInstance;

  beforeEach(() => {
    adapter = vi.fn<Adapter>();
    onSessionExpired = vi.fn<() => void>();
    const client = new ApiClient(onSessionExpired);
    axiosInstance = client.getAxiosInstance();
    axiosInstance.defaults.adapter = adapter;
    clearAccessToken();
    document.cookie = "csrf_token=; Max-Age=0; path=/";
  });

  afterEach(() => {
    clearAccessToken();
    document.cookie = "csrf_token=; Max-Age=0; path=/";
    localStorage.clear();
    vi.restoreAllMocks();
  });

  describe("request interceptor", () => {
    it("attaches the Bearer token from the in-memory session store and sends credentials", async () => {
      setAccessToken("tok-1");
      adapter.mockResolvedValue(okResponse());

      await axiosInstance.get("/products");

      const config = adapter.mock.calls[0][0] as InternalAxiosRequestConfig;
      expect(config.headers?.get("Authorization")).toBe("Bearer tok-1");
      expect(config.withCredentials).toBe(true);
    });

    it("does not attach an Authorization header when no token is in memory", async () => {
      adapter.mockResolvedValue(okResponse());

      await axiosInstance.get("/products");

      const config = adapter.mock.calls[0][0] as InternalAxiosRequestConfig;
      expect(config.headers?.get("Authorization")).toBeFalsy();
    });

    it("sends the x-csrf-token header on mutating requests when the csrf_token cookie exists", async () => {
      document.cookie = "csrf_token=csrf-abc123; path=/";
      adapter.mockResolvedValue(okResponse());

      await axiosInstance.post("/sales", {});
      await axiosInstance.get("/sales");

      const postConfig = adapter.mock.calls[0][0] as InternalAxiosRequestConfig;
      const getConfig = adapter.mock.calls[1][0] as InternalAxiosRequestConfig;
      expect(postConfig.headers?.get("x-csrf-token")).toBe("csrf-abc123");
      expect(getConfig.headers?.get("x-csrf-token")).toBeFalsy();
    });
  });

  describe("response interceptor - refresh and retry", () => {
    it("performs exactly one refresh and retries the original request once after a 401", async () => {
      setAccessToken("stale-token");
      adapter.mockImplementation(async (config) => {
        if (config.url === "/orders") {
          if (!config._retry) throw error401(config);
          return okResponse(config, { items: ["fresh"] });
        }
        if (config.url === "/auth/refresh") {
          return okResponse(config, { accessToken: "fresh-token" });
        }
        throw new Error(`Unexpected request to ${String(config.url)}`);
      });

      const response = await axiosInstance.get("/orders");

      expect(response.data).toEqual({ items: ["fresh"] });

      const urls = adapter.mock.calls.map((call) => call[0]?.url);
      // Original -> single refresh -> single retry.
      expect(urls).toEqual(["/orders", "/auth/refresh", "/orders"]);

      const retryConfig = adapter.mock.calls[2][0] as InternalAxiosRequestConfig;
      expect(retryConfig._retry).toBe(true);
      expect(retryConfig.headers?.get("Authorization")).toBe("Bearer fresh-token");
      expect(getAccessToken()).toBe("fresh-token");
      expect(onSessionExpired).not.toHaveBeenCalled();
    });

    it("dedupes concurrent 401 responses into exactly one refresh request", async () => {
      setAccessToken("stale-token");
      const retried = new Set<string>();
      adapter.mockImplementation(async (config) => {
        if (config.url === "/auth/refresh") {
          return okResponse(config, { accessToken: "fresh-token" });
        }
        if (typeof config.url === "string" && !retried.has(config.url)) {
          retried.add(config.url);
          throw error401(config);
        }
        return okResponse(config, { url: config.url });
      });

      const [a, b, c] = await Promise.all([
        axiosInstance.get("/a"),
        axiosInstance.get("/b"),
        axiosInstance.get("/c"),
      ]);

      expect(a.data).toEqual({ url: "/a" });
      expect(b.data).toEqual({ url: "/b" });
      expect(c.data).toEqual({ url: "/c" });

      const refreshCalls = adapter.mock.calls.filter(
        (call) => call[0]?.url === "/auth/refresh"
      );
      expect(refreshCalls).toHaveLength(1);
      expect(onSessionExpired).not.toHaveBeenCalled();
    });

    it("clears the session, removes the user display cache and redirects to /login when the refresh fails", async () => {
      localStorage.setItem("user", JSON.stringify({ id: "user-1" }));
      setAccessToken("stale-token");
      adapter.mockImplementation(async (config) => {
        if (config.url === "/auth/refresh") throw error401(config);
        throw error401(config);
      });

      await expect(axiosInstance.get("/orders")).rejects.toThrow();

      expect(getAccessToken()).toBeNull();
      expect(localStorage.getItem("user")).toBeNull();
      expect(onSessionExpired).toHaveBeenCalledTimes(1);

      // The refresh itself must not be retried recursively.
      const urls = adapter.mock.calls.map((call) => call[0]?.url);
      expect(urls).toEqual(["/orders", "/auth/refresh"]);
    });

    it("removes the selected organization scope when the refresh fails, so it cannot outlive the session", async () => {
      localStorage.setItem("user", JSON.stringify({ id: "user-1" }));
      localStorage.setItem("selectedOrganizationId", "org-a");
      setAccessToken("stale-token");
      adapter.mockImplementation(async (config) => {
        if (config.url === "/auth/refresh") throw error401(config);
        throw error401(config);
      });

      await expect(axiosInstance.get("/orders")).rejects.toThrow();

      // A dead session must not leave identity-scoped state behind: the request
      // layer sends this value as X-Organization-Id and the sidebar rehydrates
      // it, so the next login would inherit an organization it never chose.
      expect(localStorage.getItem("selectedOrganizationId")).toBeNull();
      expect(getAccessToken()).toBeNull();
      expect(localStorage.getItem("user")).toBeNull();
    });

    it("does not trigger a refresh for pre-auth endpoints that return 401", async () => {
      setAccessToken("tok-1");
      adapter.mockImplementation(async (config) => {
        if (config.url === "/auth/login") throw error401(config);
        throw new Error(`Unexpected request to ${String(config.url)}`);
      });

      await expect(
        axiosInstance.post("/auth/login", { email: "a@b.c", password: "nope" })
      ).rejects.toThrow();

      const refreshCalls = adapter.mock.calls.filter(
        (call) => call[0]?.url === "/auth/refresh"
      );
      expect(refreshCalls).toHaveLength(0);
      expect(onSessionExpired).not.toHaveBeenCalled();
      expect(getAccessToken()).toBe("tok-1");
    });

    it("rejects without redirecting when the retried request fails again with 401", async () => {
      setAccessToken("stale-token");
      adapter.mockImplementation(async (config) => {
        if (config.url === "/auth/refresh") {
          return okResponse(config, { accessToken: "fresh-but-revoked" });
        }
        throw error401(config); // /orders keeps failing even after retry
      });

      await expect(axiosInstance.get("/orders")).rejects.toThrow();

      const urls = adapter.mock.calls.map((call) => call[0]?.url);
      expect(urls).toEqual(["/orders", "/auth/refresh", "/orders"]);
      expect(onSessionExpired).not.toHaveBeenCalled();
    });
  });
});

/** An axios failure carrying `status`, or no response at all when omitted. */
function refreshFailure(
  config: InternalAxiosRequestConfig,
  status?: number
): AxiosError {
  if (status === undefined) {
    return new AxiosError("Network Error", AxiosError.ERR_NETWORK, config, {});
  }
  return new AxiosError(
    `Request failed with status code ${status}`,
    AxiosError.ERR_BAD_RESPONSE,
    config,
    {},
    { status, statusText: "", data: {}, headers: {}, config }
  );
}

describe("ApiClient - refresh failures that do not end the session", () => {
  let adapter: ReturnType<typeof vi.fn<Adapter>>;
  let onSessionExpired: ReturnType<typeof vi.fn<() => void>>;
  let axiosInstance: AxiosInstance;

  beforeEach(() => {
    adapter = vi.fn<Adapter>();
    onSessionExpired = vi.fn<() => void>();
    const client = new ApiClient(onSessionExpired);
    axiosInstance = client.getAxiosInstance();
    axiosInstance.defaults.adapter = adapter;
    localStorage.setItem("user", JSON.stringify({ id: "user-a" }));
    localStorage.setItem("selectedOrganizationId", "org-a");
    setAccessToken("stale-token");
  });

  afterEach(() => {
    clearAccessToken();
    localStorage.clear();
  });

  function expectSessionKept(token = "stale-token") {
    expect(getAccessToken()).toBe(token);
    expect(localStorage.getItem("user")).toBe(JSON.stringify({ id: "user-a" }));
    expect(localStorage.getItem("selectedOrganizationId")).toBe("org-a");
    expect(onSessionExpired).not.toHaveBeenCalled();
  }

  it.each([
    ["no response", undefined],
    ["429", 429],
    ["500", 500],
    ["503", 503],
  ])(
    "keeps the session after a refresh with %s and tries again on the next 401",
    async (_label, status) => {
      let refreshAttempts = 0;
      adapter.mockImplementation(async (config) => {
        if (config.url === "/auth/refresh") {
          refreshAttempts += 1;
          if (refreshAttempts === 1) throw refreshFailure(config, status);
          return okResponse(config, { accessToken: "fresh-token" });
        }
        if (!config._retry && getAccessToken() === "stale-token") {
          throw error401(config);
        }
        return okResponse(config, { ok: true });
      });

      // The caller gets its own request's refusal, not the refresh's failure.
      await expect(axiosInstance.get("/orders")).rejects.toMatchObject({
        config: { url: "/orders" },
        response: { status: 401 },
      });
      expectSessionKept();

      await expect(axiosInstance.get("/orders")).resolves.toMatchObject({
        data: { ok: true },
      });
      expect(refreshAttempts).toBe(2);
      expectSessionKept("fresh-token");
    }
  );

  it("shares one transiently failed refresh among concurrent 401s", async () => {
    adapter.mockImplementation(async (config) => {
      if (config.url === "/auth/refresh") throw refreshFailure(config, 429);
      throw error401(config);
    });

    const results = await Promise.allSettled([
      axiosInstance.get("/a"),
      axiosInstance.get("/b"),
      axiosInstance.get("/c"),
    ]);

    expect(results).toMatchObject(
      ["/a", "/b", "/c"].map((url) => ({
        status: "rejected",
        reason: { config: { url }, response: { status: 401 } },
      }))
    );
    expect(
      adapter.mock.calls.filter((call) => call[0].url === "/auth/refresh")
    ).toHaveLength(1);
    expectSessionKept();
  });

  it("does not replay a bound POS write when the refresh fails transiently", async () => {
    const token = accessToken({ sub: "user-a", organizationId: "org-a" });
    setAccessToken(token);
    adapter.mockImplementation(async (config) => {
      if (config.url === "/auth/refresh") throw refreshFailure(config);
      throw error401(config);
    });

    await expect(
      axiosInstance.post("/sales", {}, {
        posScope: { userId: "user-a", organizationId: "org-a" },
      })
    ).rejects.toMatchObject({ response: { status: 401 } });

    expect(adapter.mock.calls.map((call) => call[0].url)).toEqual([
      "/sales",
      "/auth/refresh",
    ]);
    expectSessionKept(token);
  });

  it.each([
    ["a 403", (config: InternalAxiosRequestConfig) => {
      throw refreshFailure(config, 403);
    }],
    ["a success without a token", (config: InternalAxiosRequestConfig) =>
      okResponse(config, {})],
  ])("still tears the session down when the refresh answers %s", async (_label, refresh) => {
    adapter.mockImplementation(async (config) => {
      if (config.url === "/auth/refresh") return refresh(config);
      throw error401(config);
    });

    await expect(axiosInstance.get("/orders")).rejects.toMatchObject({
      response: { status: 401 },
    });

    expect(getAccessToken()).toBeNull();
    expect(localStorage.getItem("user")).toBeNull();
    expect(localStorage.getItem("selectedOrganizationId")).toBeNull();
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
  });
});

/** The code the POS boundary answers with when the credential changed. */
const POS_SCOPE_MISMATCH = "ERR_POS_SCOPE_MISMATCH";

describe("POS request scope boundary (T13)", () => {
  let adapter: ReturnType<typeof vi.fn<Adapter>>;
  let onSessionExpired: ReturnType<typeof vi.fn<() => void>>;
  let axiosInstance: AxiosInstance;
  const posScope = { userId: "user-a", organizationId: "org-a" };

  beforeEach(() => {
    adapter = vi.fn<Adapter>();
    onSessionExpired = vi.fn<() => void>();
    const client = new ApiClient(onSessionExpired);
    axiosInstance = client.getAxiosInstance();
    axiosInstance.defaults.adapter = adapter;
    clearAccessToken();
    document.cookie = "csrf_token=; Max-Age=0; path=/";
  });

  afterEach(() => {
    clearAccessToken();
    document.cookie = "csrf_token=; Max-Age=0; path=/";
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it.each(["/locations/pos-context", "/sales", "/loans/pos-initiation"])(
    "never dispatches %s when the POS session cannot be verified",
    async (url) => {
      adapter.mockResolvedValue(okResponse());

      await expect(
        axiosInstance.request({ url, method: url === "/locations/pos-context" ? "get" : "post", posScope })
      ).rejects.toMatchObject({ code: POS_SCOPE_MISMATCH });

      expect(adapter).not.toHaveBeenCalled();
      expect(onSessionExpired).not.toHaveBeenCalled();
    }
  );

  it.each(["/locations/pos-context", "/sales", "/loans/pos-initiation"])(
    "never dispatches %s under another user's credential",
    async (url) => {
      setAccessToken(accessToken({ sub: "user-b", organizationId: "org-a" }));

      await expect(
        axiosInstance.request({ url, method: url === "/locations/pos-context" ? "get" : "post", posScope })
      ).rejects.toMatchObject({ code: POS_SCOPE_MISMATCH });

      // Fail closed: the request never reaches the transport.
      expect(adapter).not.toHaveBeenCalled();
    }
  );

  it.each(["/locations/pos-context", "/sales", "/loans/pos-initiation"])(
    "never dispatches %s under another tenant's credential",
    async (url) => {
      setAccessToken(accessToken({ sub: "user-a", organizationId: "org-b" }));

      await expect(
        axiosInstance.request({ url, method: url === "/locations/pos-context" ? "get" : "post", posScope })
      ).rejects.toMatchObject({ code: POS_SCOPE_MISMATCH });

      expect(adapter).not.toHaveBeenCalled();
    }
  );

  it("sends a bound request on the expected tenant when the platform session has no tenant of its own", async () => {
    localStorage.setItem("selectedOrganizationId", "org-a");
    setAccessToken(
      accessToken({ sub: "admin-1", organizationId: null, role: "SUPER_ADMIN" })
    );
    adapter.mockResolvedValue(okResponse());

    await axiosInstance.post("/sales", {}, {
      posScope: { userId: "admin-1", organizationId: "org-a" },
    });

    const config = adapter.mock.calls[0][0] as InternalAxiosRequestConfig;
    expect(config.headers?.get("X-Organization-Id")).toBe("org-a");
  });

  it("does not dispatch the retried POS write when the refreshed session names another tenant", async () => {
    setAccessToken(accessToken({ sub: "user-a", organizationId: "org-a" }));
    adapter.mockImplementation(async (config) => {
      if (config.url === "/auth/refresh") {
        // Another tab rotated the shared cookie onto another organization.
        return okResponse(config, {
          accessToken: accessToken({ sub: "user-a", organizationId: "org-b" }),
        });
      }
      throw error401(config);
    });

    await expect(
      axiosInstance.post("/loans/pos-initiation", {}, { posScope })
    ).rejects.toMatchObject({ code: POS_SCOPE_MISMATCH });

    const urls = adapter.mock.calls.map((call) => call[0]?.url);
    // Original -> single refresh -> NO second dispatch of the POS write.
    expect(urls).toEqual(["/loans/pos-initiation", "/auth/refresh"]);
    expect(getAccessToken()).toBe(
      accessToken({ sub: "user-a", organizationId: "org-b" })
    );
  });

  it("still retries a bound POS write once when the refresh keeps the same user and tenant", async () => {
    setAccessToken(accessToken({ sub: "user-a", organizationId: "org-a" }));
    adapter.mockImplementation(async (config) => {
      if (config.url === "/auth/refresh") {
        return okResponse(config, {
          accessToken: accessToken({ sub: "user-a", organizationId: "org-a" }),
        });
      }
      if (!config._retry) throw error401(config);
      return okResponse(config, { id: "sale-1" });
    });

    const response = await axiosInstance.post("/sales", {}, { posScope });

    expect(response.data).toEqual({ id: "sale-1" });
    const urls = adapter.mock.calls.map((call) => call[0]?.url);
    expect(urls).toEqual(["/sales", "/auth/refresh", "/sales"]);
    const retryConfig = adapter.mock.calls[2][0] as InternalAxiosRequestConfig;
    expect(retryConfig._retry).toBe(true);
    expect(retryConfig.headers?.get("Authorization")).toBe(
      `Bearer ${accessToken({ sub: "user-a", organizationId: "org-a" })}`
    );
    expect(retryConfig.headers?.get("X-Organization-Id")).toBe("org-a");
  });

  it("leaves every other request outside the POS binding", async () => {
    setAccessToken(accessToken({ sub: "user-b", organizationId: "org-b" }));
    adapter.mockResolvedValue(okResponse());

    await axiosInstance.get("/products");
    await axiosInstance.post("/customers", {});

    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it("does not send a body field or change the request payload of a bound sale", async () => {
    setAccessToken(accessToken({ sub: "user-a", organizationId: "org-a" }));
    adapter.mockResolvedValue(okResponse());
    const payload = {
      items: [{ productId: "p1", quantity: 1, discountAmount: 0 }],
      payments: [{ method: "CASH", amount: 1000 }],
      discountAmount: 0,
    };

    await axiosInstance.post("/sales", payload, { posScope });

    const config = adapter.mock.calls[0][0] as InternalAxiosRequestConfig;
    expect(JSON.parse(config.data as string)).toEqual(payload);
  });
});

describe("public API error contract", () => {
  it("prefers the canonical safe message and retains its requestId", () => {
    const error = new AxiosError("client diagnostic");
    error.response = {
      status: 400,
      statusText: "Bad Request",
      data: {
        code: "VALIDATION_ERROR",
        message: "El precio no es válido",
        requestId: "request-123",
        details: "must not be shown",
      },
      headers: {},
      config: baseConfig(),
    };

    expect(getApiErrorDetails(error, "Fallback")).toEqual({
      code: "VALIDATION_ERROR",
      message: "El precio no es válido",
      requestId: "request-123",
    });
    expect(getApiErrorMessage(error, "Fallback")).toBe("El precio no es válido");
  });

  it("supports only bounded legacy safe messages and never promotes nested diagnostics", () => {
    const legacy = new AxiosError("client diagnostic");
    legacy.response = {
      status: 400,
      statusText: "Bad Request",
      data: { message: ["Nombre requerido", "SKU requerido"] },
      headers: {},
      config: baseConfig(),
    };
    expect(getApiErrorDetails(legacy, "Fallback").message).toBe(
      "Nombre requerido, SKU requerido",
    );

    const nested = new AxiosError("client diagnostic");
    nested.response = {
      status: 500,
      statusText: "Internal Server Error",
      data: { error: { message: "database password=secret" } },
      headers: {},
      config: baseConfig(),
    };
    expect(getApiErrorMessage(nested, "Safe fallback")).toBe("Safe fallback");
  });

  it("does not use arbitrary client Error text when the response has no safe message", () => {
    const error = new Error("internal stack marker");

    expect(getApiErrorDetails(error, "Safe fallback")).toEqual({
      code: "UNKNOWN_ERROR",
      message: "Safe fallback",
      requestId: undefined,
    });
  });

  describe("coordinated rollout rollback", () => {
    it("restores the prior compatible contract across backend and frontend as one change set", () => {
      const auditLog = { create: vi.fn() };
      const rolloutResponse = canonicalUnexpectedError("rollback-request-42");

      const rolloutClientView = getApiErrorDetails(
        new AxiosError("client-side diagnostic", "ERR_BAD_RESPONSE", baseConfig(), {}, {
          status: 500,
          statusText: "Internal Server Error",
          data: rolloutResponse,
          headers: {},
          config: baseConfig(),
        }),
        "Safe fallback",
      );
      expect(rolloutClientView).toEqual({
        code: "INTERNAL_SERVER_ERROR",
        message: "Internal server error",
        requestId: "rollback-request-42",
      });
      expect(JSON.stringify(rolloutClientView)).not.toContain(
        "ROLLBACK-SENSITIVE-DIAGNOSTIC",
      );

      const priorCompatibleResponse = {
        statusCode: 500,
        message: "The server could not complete the request",
        error: "Internal Server Error",
      };
      const rolledBackClientView = getApiErrorDetails(
        new AxiosError("client-side diagnostic", "ERR_BAD_RESPONSE", baseConfig(), {}, {
          status: 500,
          statusText: "Internal Server Error",
          data: priorCompatibleResponse,
          headers: {},
          config: baseConfig(),
        }),
        "Safe fallback",
      );

      expect(rolledBackClientView).toEqual({
        code: "UNKNOWN_ERROR",
        message: "The server could not complete the request",
        requestId: undefined,
      });
      expect(auditLog.create).not.toHaveBeenCalled();
    });

    it("keeps the prior client fallback safe when rollback receives legacy diagnostic fields", () => {
      const rolledBackClientView = getApiErrorDetails(
        new AxiosError("client-side diagnostic", "ERR_BAD_RESPONSE", baseConfig(), {}, {
          status: 500,
          statusText: "Internal Server Error",
          data: {
            statusCode: 500,
            message: "The server could not complete the request",
            error: { message: "ROLLBACK-SENSITIVE-DIAGNOSTIC", stack: "private stack" },
            details: "ROLLBACK-SENSITIVE-DIAGNOSTIC",
          },
          headers: {},
          config: baseConfig(),
        }),
        "Safe fallback",
      );

      expect(rolledBackClientView.message).toBe(
        "The server could not complete the request",
      );
      expect(JSON.stringify(rolledBackClientView)).not.toContain(
        "ROLLBACK-SENSITIVE-DIAGNOSTIC",
      );
    });
  });
});

describe("ApiClient - another person signed in on this browser (S52)", () => {
  let adapter: ReturnType<typeof vi.fn<Adapter>>;
  let onSessionExpired: ReturnType<typeof vi.fn<() => void>>;
  let client: ApiClient;
  const userA = accessToken({ sub: "user-a", organizationId: "org-a" });
  const userB = accessToken({ sub: "user-b", organizationId: "org-b" });
  const message =
    "Otra persona inició sesión en este navegador. No se guardó nada.";
  const refused = { code: "ERR_SESSION_CHANGED", message };

  /** Every request of A has expired, and the refresh cookie is now `next`'s. */
  function cookieBelongsTo(next: string) {
    adapter.mockImplementation(async (config) => {
      if (config.url === "/auth/refresh") {
        return okResponse(config, { accessToken: next });
      }
      if (config.headers.get("Authorization") === `Bearer ${userA}`) {
        throw error401(config);
      }
      return okResponse(config, { ok: true });
    });
  }

  const sentUrls = () => adapter.mock.calls.map((call) => call[0].url);

  beforeEach(() => {
    adapter = vi.fn<Adapter>();
    onSessionExpired = vi.fn<() => void>();
    client = new ApiClient(onSessionExpired);
    client.getAxiosInstance().defaults.adapter = adapter;
    // What B's sign in left in the storage both tabs share.
    localStorage.setItem("user", JSON.stringify({ id: "user-b" }));
    localStorage.setItem("selectedOrganizationId", "org-b");
    setAccessToken(userA);
  });

  afterEach(() => {
    resetSessionChanged();
    clearAccessToken();
    localStorage.clear();
  });

  function expectNothingAdoptedNorTornDown() {
    expect(getAccessToken()).toBe(userA);
    expect(localStorage.getItem("user")).toBe(JSON.stringify({ id: "user-b" }));
    expect(localStorage.getItem("selectedOrganizationId")).toBe("org-b");
    expect(onSessionExpired).not.toHaveBeenCalled();
  }

  it("never sends an expense again under the other person", async () => {
    cookieBelongsTo(userB);

    const error = await client
      .post("/expenses", { amount: 1000 })
      .catch((reason: unknown) => reason);

    expect(error).toMatchObject({ code: refused.code });
    expect(getApiErrorDetails(error, "Error al crear el gasto")).toMatchObject(
      refused
    );
    expect(sentUrls()).toEqual(["/expenses", "/auth/refresh"]);
    expectNothingAdoptedNorTornDown();
  });

  it("stops the next write after a background question found out", async () => {
    cookieBelongsTo(userB);

    await expect(client.get("/alerts")).rejects.toMatchObject(refused);
    await expect(client.post("/expenses", {})).rejects.toMatchObject(refused);

    expect(sentUrls()).toEqual(["/alerts", "/auth/refresh"]);
    expectNothingAdoptedNorTornDown();
  });

  it.each([
    ["get", "/alerts"],
    ["get", "/sales"],
    ["post", "/expenses"],
    ["post", "/auth/logout"],
    ["post", "/auth/refresh"],
  ])("sends no %s %s from then on", async (method, url) => {
    cookieBelongsTo(userB);
    await expect(client.get("/alerts")).rejects.toMatchObject(refused);
    adapter.mockClear();

    await expect(
      client.getAxiosInstance().request({ method, url })
    ).rejects.toMatchObject(refused);

    expect(adapter).not.toHaveBeenCalled();
    expectNothingAdoptedNorTornDown();
  });

  it("rejects every waiting request without sending any of them again", async () => {
    cookieBelongsTo(userB);

    const results = await Promise.allSettled([
      client.post("/a"),
      client.post("/b"),
      client.get("/c"),
    ]);

    expect(results).toMatchObject(
      [1, 2, 3].map(() => ({ status: "rejected", reason: refused }))
    );
    expect(sentUrls()).toEqual(["/a", "/b", "/c", "/auth/refresh"]);
    expectNothingAdoptedNorTornDown();
  });

  it("does not sign anybody out when a request in flight is refused late", async () => {
    let answerLate: () => void = () => {};
    cookieBelongsTo(userB);
    const answers = adapter.getMockImplementation()!;
    adapter.mockImplementation((config) =>
      config.url === "/slow"
        ? new Promise((_resolve, reject) => {
            answerLate = () => reject(error401(config));
          })
        : answers(config)
    );

    const slow = client.post("/slow");
    await expect(client.get("/alerts")).rejects.toMatchObject(refused);
    answerLate();

    await expect(slow).rejects.toMatchObject(refused);
    expect(sentUrls()).toEqual(["/slow", "/alerts", "/auth/refresh"]);
    expectNothingAdoptedNorTornDown();
  });

  it.each([
    ["the same person signed in again", userA, accessToken({ sub: "user-a" })],
    ["the new token has no readable user", userA, "opaque-token"],
    ["the old token has no readable user", "opaque-old", userB],
    ["the new token names no user", userA, accessToken({ role: "ADMIN" })],
  ])("adopts the refresh when %s", async (_label, current, next) => {
    setAccessToken(current);
    adapter.mockImplementation(async (config) => {
      if (config.url === "/auth/refresh") {
        return okResponse(config, { accessToken: next });
      }
      if (!config._retry) throw error401(config);
      return okResponse(config, { ok: true });
    });

    await expect(client.post("/expenses", {})).resolves.toMatchObject({
      data: { ok: true },
    });
    await expect(client.post("/expenses", {})).resolves.toBeTruthy();
    expect(getAccessToken()).toBe(next);
  });

  it("answers a refused POS request as never sent, with its own message", async () => {
    const error = await client
      .post("/sales", {}, {
        posScope: { userId: "user-c", organizationId: "org-a" },
      })
      .catch((reason: unknown) => reason);

    // A status of its own: no caller may take it for a reply that got lost.
    expect(error).toMatchObject({
      code: "ERR_POS_SCOPE_MISMATCH",
      response: { status: 412 },
    });
    expect(getApiErrorMessage(error, "Error al realizar la venta")).toBe(
      "La sesión cambió de usuario u organización; no se envió la solicitud del punto de venta."
    );
    expect(adapter).not.toHaveBeenCalled();
  });
});
