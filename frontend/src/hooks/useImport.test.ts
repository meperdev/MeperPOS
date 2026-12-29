import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useMutation, useMutationState } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { api } from "@/lib/api";
import { applyOrganizationScope, readOrganizationScope } from "@/lib/organizationScope";
import type {
  ImportFullJobStatus,
  ImportSheetStatus,
  ImportSheetRowError,
  ImportStartResponse,
} from "@/types";
import { useImport } from "./useImport";
import { useProducts } from "./useProducts";
import { ImportProvider, useFullImport } from "@/contexts/ImportContext";

const auth = vi.hoisted(() => ({
  user: { id: "u", organizationId: "a" } as { id: string; organizationId: string; role?: string } | null,
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));

vi.mock("@/lib/api", () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    postWithFormData: vi.fn(),
    downloadData: vi.fn(),
  },
}));

type MockApi = {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  postWithFormData: ReturnType<typeof vi.fn>;
  downloadData: ReturnType<typeof vi.fn>;
};

const apiMock = api as unknown as MockApi;

function makeRowError(
  overrides: Partial<ImportSheetRowError> = {},
): ImportSheetRowError {
  return {
    rowIndex: 5,
    sheetId: "productos",
    errorCode: "INVALID_PRICE",
    message: "Precio de venta inválido",
    mappedData: { name: "Coca Cola", salePrice: "abc" },
    editableFields: ["name", "salePrice"],
    retried: false,
    retriedSuccess: false,
    ...overrides,
  };
}

function makeSheet(overrides: Partial<ImportSheetStatus> = {}): ImportSheetStatus {
  return {
    sheetId: "productos",
    status: "COMPLETED",
    totalRows: 10,
    processedRows: 10,
    imported: 9,
    skipped: 0,
    updated: 0,
    unchanged: 0,
    errors: 1,
    warnings: 0,
    notices: [],
    ...overrides,
  };
}

function makeFullStatus(
  overrides: Partial<ImportFullJobStatus> = {},
): ImportFullJobStatus {
  return {
    jobId: "job-1",
    status: "COMPLETED",
    fileName: "import.xlsx",
    totalRows: 20,
    processedRows: 20,
    importedCount: 18,
    skippedCount: 1,
    updated: 0,
    unchanged: 0,
    errorCount: 1,
    warningCount: 0,
    ignoredSheets: [],
    sheets: [makeSheet(), makeSheet({ sheetId: "clientes", errors: 0 })],
    errors: [makeRowError({ sheetId: "clientes" })],
    ...overrides,
  };
}

function makeStart(jobId = "job-1"): ImportStartResponse {
  return { jobId, totalRows: 20, detectedColumns: ["name", "salePrice"], columnMapping: {} };
}

function wrapperWith(queryClient: QueryClient) {
  return function wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

function makeQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

describe("useImport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.postWithFormData.mockResolvedValue({ data: makeStart() });
    apiMock.get.mockResolvedValue({ data: makeFullStatus() });
    apiMock.post.mockResolvedValue({ data: makeFullStatus() });
    apiMock.downloadData.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe("product list freshness", () => {
    function setup() {
      const client = makeQueryClient();
      client.setDefaultOptions({ queries: { staleTime: 60_000, retry: false } });
      const wrapper = wrapperWith(client);
      let names = ["Pan"];
      const products = vi.fn(async () => ({
        data: { data: names.map((name) => ({ name })) },
      }));
      let status = makeFullStatus();
      apiMock.get.mockImplementation(async (url: string) =>
        url === "/products" ? products() : { data: status },
      );
      const list = () => renderHook(
        () => useProducts().data?.data.map((product) => product.name),
        { wrapper },
      );
      return {
        client,
        wrapper,
        list,
        products,
        session: ({ children }: { children: ReactNode }) =>
          createElement(QueryClientProvider, { client },
            createElement(ImportProvider, null, children),
          ),
        setStatus: (next: ImportFullJobStatus) => { status = next; },
        addProduct: () => { names = [...names, "Leche"]; },
      };
    }

    it("keeps one status poll across navigation, even when leaving during upload", async () => {
      const app = setup();
      const list = app.list();
      await waitFor(() => expect(list.result.current).toEqual(["Pan"]));
      app.setStatus(makeFullStatus({ status: "PROCESSING" }));
      let finishUpload!: () => void;
      apiMock.postWithFormData.mockImplementationOnce(() => new Promise((resolve) => {
        finishUpload = () => resolve({ data: makeStart() });
      }));
      let current!: ReturnType<typeof useImport<"full">>;
      function Page() {
        current = useFullImport();
        return null;
      }
      const page = render(createElement(Page), {
        wrapper: app.session,
      });
      await act(async () => { current.startImport.mutate(new File([], "data.xlsx")); });
      page.rerender(createElement("div"));
      await act(async () => finishUpload());
      const polls = () => apiMock.get.mock.calls.filter(([url]) => url === "/imports/job-1/status");
      await waitFor(() => expect(polls()).toHaveLength(1));
      expect(app.products).toHaveBeenCalledTimes(1);
      app.addProduct();
      app.setStatus(makeFullStatus());
      await waitFor(() => expect(list.result.current).toEqual(["Pan", "Leche"]), { timeout: 2500 });
      page.rerender(createElement(Page));
      expect(current.statusQuery.data?.status).toBe("COMPLETED");
      expect(polls()).toHaveLength(2);
      expect(app.products).toHaveBeenCalledTimes(2);
    });

    it("does not restore a late upload after logout and sign-in as the same user", async () => {
      const app = setup();
      const user = auth.user;
      let finish!: () => void;
      apiMock.postWithFormData.mockImplementationOnce(() => new Promise((resolve) => {
        finish = () => resolve({ data: makeStart() });
      }));
      const job = renderHook(() => useFullImport(), {
        wrapper: app.session,
      });
      await act(async () => { job.result.current.startImport.mutate(new File([], "data.xlsx")); });
      auth.user = null;
      job.rerender();
      auth.user = user;
      job.rerender();
      await act(async () => finish());
      expect(job.result.current.jobId).toBeNull();
      expect(job.result.current.startData).toBeNull();
      expect(apiMock.get).not.toHaveBeenCalled();
    });

    it("polls a running job every 2 seconds", async () => {
      const app = setup();
      const job = renderHook(() => useFullImport(), { wrapper: app.session });
      app.setStatus(makeFullStatus({ status: "PROCESSING" }));
      await act(async () => {
        await job.result.current.startImport.mutateAsync(new File([], "data.xlsx"));
      });
      await waitFor(() => expect(job.result.current.statusQuery.data?.status).toBe("PROCESSING"));
      vi.useFakeTimers();
      try {
        // The interval in place was timed with real timers: restart it.
        await act(async () => { await job.result.current.statusQuery.refetch(); });
        apiMock.get.mockClear();
        await act(async () => { await vi.advanceTimersByTimeAsync(1900); });
        expect(apiMock.get).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        expect(apiMock.get).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps polling while the photos run and refreshes products when they end", async () => {
      const app = setup();
      const list = app.list();
      await waitFor(() => expect(list.result.current).toEqual(["Pan"]));
      // Photo-only rows: nothing written by the rows themselves.
      const photosOnly = (images: ImportFullJobStatus["images"]) =>
        makeFullStatus({
          sheets: [makeSheet({ imported: 0, unchanged: 1, errors: 0 })],
          images,
        });
      const running = {
        status: "RUNNING" as const, total: 1, saved: 0, skipped: 0, failed: 0, errors: [],
      };
      app.setStatus(photosOnly(running));
      const job = renderHook(() => useFullImport(), { wrapper: app.session });
      vi.useFakeTimers();
      try {
        const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
        const polls = () =>
          apiMock.get.mock.calls.filter(([url]) => url === "/imports/job-1/status").length;
        await act(async () => {
          await job.result.current.startImport.mutateAsync(new File([], "data.xlsx"));
        });
        await tick();
        expect(polls()).toBe(1);
        await tick(2000);
        expect(polls()).toBe(2);
        expect(app.products).toHaveBeenCalledTimes(1);

        app.addProduct();
        app.setStatus(photosOnly({ ...running, status: "COMPLETED", saved: 1 }));
        await tick(2000);
        await tick(10);
        expect(polls()).toBe(3);
        expect(app.products).toHaveBeenCalledTimes(2);
        await tick(10_000);
        expect(polls()).toBe(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops polling when a processing job disappears from the server", async () => {
      const app = setup();
      const job = renderHook(() => useFullImport(), { wrapper: app.session });
      app.setStatus(makeFullStatus({ status: "PROCESSING" }));
      await act(async () => {
        await job.result.current.startImport.mutateAsync(new File([], "data.xlsx"));
      });
      await waitFor(() => expect(job.result.current.statusQuery.data?.status).toBe("PROCESSING"));
      expect(job.result.current.statusQuery.isError).toBe(false);
      vi.useFakeTimers();
      try {
        apiMock.get.mockRejectedValue({ isAxiosError: true, response: { status: 404 } });
        await act(async () => { await job.result.current.statusQuery.refetch(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
        expect(apiMock.get).toHaveBeenCalledTimes(2);
        expect(job.result.current.statusQuery.isError).toBe(true);
        expect(job.result.current.jobMissing).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("removes the old import from cache when a SuperAdmin switches organizations", async () => {
      const app = setup();
      const user = auth.user;
      const initialScope = readOrganizationScope();
      auth.user = { id: "admin", organizationId: "home", role: "SUPER_ADMIN" };
      applyOrganizationScope(app.client, "a");
      const job = renderHook(() => useFullImport(), { wrapper: app.session });
      try {
        app.setStatus(makeFullStatus({ status: "PROCESSING" }));
        await act(async () => {
          await job.result.current.startImport.mutateAsync(new File([], "data.xlsx"));
        });
        await waitFor(() => expect(job.result.current.statusQuery.data?.status).toBe("PROCESSING"));
        const key = ["imports", "full", "job-1"];
        expect(app.client.getQueryData(key)).toBeDefined();
        expect(apiMock.get).toHaveBeenCalledTimes(1);

        let release!: () => void;
        apiMock.get.mockImplementationOnce(() => new Promise((resolve) => {
          release = () => resolve({ data: makeFullStatus() });
        }));
        act(() => { void job.result.current.statusQuery.refetch(); });
        expect(apiMock.get).toHaveBeenCalledTimes(2);
        await act(async () => {
          expect(applyOrganizationScope(app.client, "b")).toBe(true);
        });
        await act(async () => release());
        expect(readOrganizationScope()).toBe("b");
        expect(job.result.current.jobId).toBeNull();
        expect(job.result.current.statusQuery.data).toBeUndefined();
        expect(app.client.getQueryData(key)).toBeUndefined();
        expect(app.client.getQueryState(key)).toBeUndefined();
        expect(apiMock.get).toHaveBeenCalledTimes(2);
      } finally {
        job.unmount();
        applyOrganizationScope(app.client, initialScope);
        auth.user = user;
      }
    });

    it("forgets uploads and row retries on scope change, but keeps unrelated operations", async () => {
      const app = setup();
      const user = auth.user;
      const initialScope = readOrganizationScope();
      auth.user = { id: "admin", organizationId: "home", role: "SUPER_ADMIN" };
      applyOrganizationScope(app.client, "a");
      const view = renderHook(() => ({
        job: useFullImport(),
        other: useMutation({ mutationKey: ["other"], mutationFn: async () => "unrelated" }),
        results: useMutationState({ select: (mutation) => mutation.state.data }),
      }), { wrapper: app.session });
      try {
        await act(async () => {
          await view.result.current.other.mutateAsync();
          await view.result.current.job.startImport.mutateAsync(new File([], "products.xlsx"));
        });
        await waitFor(() => expect(view.result.current.job.statusQuery.data).toBeDefined());
        await act(async () => {
          await view.result.current.job.retryRow.mutateAsync({
            sheetId: "productos", rowIndex: 5, correctedData: { salePrice: 2 },
          });
        });
        await waitFor(() => expect(view.result.current.results).toEqual([
          "unrelated", makeStart(), makeFullStatus(),
        ]));
        act(() => { applyOrganizationScope(app.client, "b"); });
        await waitFor(() => expect(view.result.current.results).toEqual(["unrelated"]));
        expect(view.result.current.job.startImport.variables).toBeUndefined();
        expect(view.result.current.job.retryRow.variables).toBeUndefined();
        expect(view.result.current.other.data).toBe("unrelated");
      } finally {
        view.unmount();
        applyOrganizationScope(app.client, initialScope);
        auth.user = user;
      }
    });

    it("drops the current job and a pending retry when the organization changes", async () => {
      const app = setup();
      const job = renderHook(() => useFullImport(), { wrapper: app.session });
      await act(async () => {
        await job.result.current.startImport.mutateAsync(new File([], "data.xlsx"));
      });
      await waitFor(() => expect(job.result.current.statusQuery.data?.status).toBe("COMPLETED"));
      const list = app.list();
      await waitFor(() => expect(list.result.current).toEqual(["Pan"]));
      let finish!: () => void;
      apiMock.post.mockImplementationOnce(() => new Promise((resolve) => {
        finish = () => resolve({ data: makeFullStatus({ sheets: [makeSheet({ imported: 10 })] }) });
      }));
      await act(async () => {
        job.result.current.retryRow.mutate({ rowIndex: 5, sheetId: "productos", correctedData: {} });
      });
      const user = auth.user;
      auth.user = { id: "u", organizationId: "b" };
      job.rerender();
      await act(async () => finish());
      auth.user = user;
      job.rerender();
      expect(job.result.current.jobId).toBeNull();
      expect(job.result.current.statusQuery.data).toBeUndefined();
      expect(app.products).toHaveBeenCalledTimes(1);
    });

    it.each(["COMPLETED", "FAILED"] as const)(
      "refreshes a closed list on %s when products were created",
      async (status) => {
        const app = setup();
        const before = app.list();
        await waitFor(() => expect(before.result.current).toEqual(["Pan"]));
        before.unmount();
        app.addProduct();
        app.setStatus(makeFullStatus({ status }));
        const job = renderHook(() => useImport({ mode: "full" }), { wrapper: app.wrapper });
        await act(async () => {
          await job.result.current.startImport.mutateAsync(new File([], "data.xlsx"));
        });
        await waitFor(() => expect(job.result.current.statusQuery.data?.status).toBe(status));
        expect(app.products).toHaveBeenCalledTimes(1);
        const after = app.list();
        await waitFor(() => expect(after.result.current).toEqual(["Pan", "Leche"]));
        expect(app.products).toHaveBeenCalledTimes(2);
      },
    );

    it("replaces a pending list once after a successful product retry", async () => {
      const app = setup();
      const job = renderHook(() => useImport({ mode: "full" }), { wrapper: app.wrapper });
      await act(async () => {
        await job.result.current.startImport.mutateAsync(new File([], "data.xlsx"));
      });
      await waitFor(() => expect(job.result.current.statusQuery.data?.status).toBe("COMPLETED"));
      let release!: () => void;
      app.products.mockImplementationOnce(() => new Promise((resolve) => {
        release = () => resolve({ data: { data: [{ name: "Pan" }] } });
      }));
      const list = app.list();
      app.addProduct();
      apiMock.post.mockResolvedValueOnce({ data: makeFullStatus({
        sheets: [makeSheet({ imported: 10 })],
        errors: [makeRowError({ retried: true, retriedSuccess: true })],
      }) });
      await act(async () => {
        await job.result.current.retryRow.mutateAsync({
          rowIndex: 5, sheetId: "productos", correctedData: { salePrice: 2 },
        });
        release();
      });
      await waitFor(() => expect(list.result.current).toEqual(["Pan", "Leche"]));
      expect(app.products).toHaveBeenCalledTimes(2);
    });

    it("replaces the list after an import that only updated products", async () => {
      const app = setup();
      const list = app.list();
      await waitFor(() => expect(list.result.current).toEqual(["Pan"]));
      app.addProduct();
      app.setStatus(makeFullStatus({ sheets: [makeSheet({ imported: 0, updated: 3 })] }));
      const job = renderHook(() => useImport({ mode: "full" }), { wrapper: app.wrapper });
      await act(async () => {
        await job.result.current.startImport.mutateAsync(new File([], "data.xlsx"));
      });
      await waitFor(() => expect(list.result.current).toEqual(["Pan", "Leche"]));
      expect(app.products).toHaveBeenCalledTimes(2);
    });

    it("ignores other sheets and a retry that still failed despite HTTP success", async () => {
      const app = setup();
      const list = app.list();
      await waitFor(() => expect(list.result.current).toEqual(["Pan"]));
      const status = makeFullStatus({ sheets: [makeSheet({ imported: 0 }), makeSheet({ sheetId: "clientes" })] });
      app.setStatus(status);
      const job = renderHook(() => useImport({ mode: "full" }), { wrapper: app.wrapper });
      await act(async () => {
        await job.result.current.startImport.mutateAsync(new File([], "data.xlsx"));
      });
      await waitFor(() => expect(job.result.current.statusQuery.data?.status).toBe("COMPLETED"));
      apiMock.post.mockResolvedValueOnce({ data: { ...status, errors: [makeRowError({ retried: true })] } });
      await act(async () => {
        await job.result.current.retryRow.mutateAsync({
          rowIndex: 5, sheetId: "productos", correctedData: { salePrice: "abc" },
        });
      });
      expect(list.result.current).toEqual(["Pan"]);
      expect(app.products).toHaveBeenCalledTimes(1);
    });
  });

  describe("preview and confirm", () => {
    const preview = {
      jobId: "job-1", fileName: "data.xlsx", totalRows: 2, willCreate: 2,
      errorCount: 0, existingCount: 0, ignoredSheets: [], sheets: [],
    };

    function setup() {
      const client = makeQueryClient();
      const view = renderHook(() => ({
        job: useFullImport(),
        results: useMutationState({ select: (mutation) => mutation.state.data }),
      }), {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(QueryClientProvider, { client },
            createElement(ImportProvider, null, children),
          ),
      });
      return { client, view };
    }

    function deferred(mock: ReturnType<typeof vi.fn>, data: unknown) {
      let finish!: () => void;
      mock.mockImplementationOnce(() => new Promise((resolve) => {
        finish = () => resolve({ data });
      }));
      return () => finish();
    }

    it.each(["logout", "organization"] as const)(
      "clears the preview and its cached answer on %s",
      async (change) => {
        const user = auth.user;
        apiMock.postWithFormData.mockResolvedValue({ data: preview });
        const { view } = setup();
        await act(async () => {
          await view.result.current.job.previewImport.mutateAsync(new File([], "data.xlsx"));
        });
        expect(view.result.current.job.preview).toEqual(preview);
        expect(view.result.current.job.jobId).toBeNull();

        auth.user = change === "logout" ? null : { id: "u", organizationId: "b" };
        view.rerender();
        auth.user = user;
        view.rerender();

        expect(view.result.current.job.preview).toBeNull();
        await waitFor(() => expect(view.result.current.results).toEqual([]));
        expect(apiMock.get).not.toHaveBeenCalled();
      },
    );

    it.each(["logout", "organization"] as const)(
      "does not show a preview answered after %s",
      async (change) => {
        const user = auth.user;
        const finish = deferred(apiMock.postWithFormData, preview);
        const { view } = setup();
        await act(async () => {
          view.result.current.job.previewImport.mutate(new File([], "data.xlsx"));
        });
        auth.user = change === "logout" ? null : { id: "u", organizationId: "b" };
        view.rerender();
        auth.user = user;
        view.rerender();
        await act(async () => finish());

        expect(view.result.current.job.preview).toBeNull();
      },
    );

    it("does not show a preview answered for the organization a SuperAdmin left", async () => {
      const user = auth.user;
      const initialScope = readOrganizationScope();
      auth.user = { id: "admin", organizationId: "home", role: "SUPER_ADMIN" };
      const finish = deferred(apiMock.postWithFormData, preview);
      const { client, view } = setup();
      try {
        act(() => { applyOrganizationScope(client, "a"); });
        await act(async () => {
          view.result.current.job.previewImport.mutate(new File([], "data.xlsx"));
        });
        act(() => { applyOrganizationScope(client, "b"); });
        await act(async () => finish());
        expect(view.result.current.job.preview).toBeNull();
      } finally {
        view.unmount();
        applyOrganizationScope(client, initialScope);
        auth.user = user;
      }
    });

    it("does not follow a confirm answered after the organization changes", async () => {
      const user = auth.user;
      const finish = deferred(apiMock.post, { jobId: "job-1", totalRows: 2, sheets: [] });
      const { view } = setup();
      await act(async () => {
        view.result.current.job.confirmImport.mutate(preview);
      });
      auth.user = { id: "u", organizationId: "b" };
      view.rerender();
      await act(async () => finish());
      auth.user = user;

      expect(view.result.current.job.jobId).toBeNull();
      expect(apiMock.get).not.toHaveBeenCalled();
    });
  });

  describe("full mode", () => {
    it("starts a full import by posting FormData to /imports/full", async () => {
      const { result } = renderHook(() => useImport({ mode: "full" }), {
        wrapper: wrapperWith(makeQueryClient()),
      });

      const file = new File(["xlsx"], "import.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      await result.current.startImport.mutateAsync(file);

      expect(apiMock.postWithFormData).toHaveBeenCalledOnce();
      const [url, formData] = apiMock.postWithFormData.mock.calls[0] as [
        string,
        FormData,
      ];
      expect(url).toBe("/imports/full");
      expect(formData).toBeInstanceOf(FormData);
      expect(formData.get("file")).toBe(file);
      await waitFor(() => expect(result.current.jobId).toBe("job-1"));
    });

    it("polls the sheet-aware status from /imports/:jobId/status and exposes the sheet breakdown", async () => {
      const queryClient = makeQueryClient();
      const { result } = renderHook(() => useImport({ mode: "full" }), {
        wrapper: wrapperWith(queryClient),
      });

      await result.current.startImport.mutateAsync(new File(["x"], "import.xlsx"));

      await waitFor(() => expect(result.current.statusQuery.data?.sheets).toHaveLength(2));
      expect(apiMock.get).toHaveBeenCalledWith("/imports/job-1/status");
      expect(result.current.statusQuery.data?.sheets[0].sheetId).toBe("productos");
      expect(result.current.statusQuery.data?.sheets[0].imported).toBe(9);
      expect(result.current.statusQuery.data?.errors[0].sheetId).toBe("clientes");
    });

    it("retries a failed row sending its sheetId to /imports/:jobId/retry-row", async () => {
      const { result } = renderHook(() => useImport({ mode: "full" }), {
        wrapper: wrapperWith(makeQueryClient()),
      });

      await result.current.startImport.mutateAsync(new File(["x"], "import.xlsx"));
      await waitFor(() => expect(result.current.jobId).toBe("job-1"));
      await result.current.retryRow.mutateAsync({
        rowIndex: 5,
        sheetId: "clientes",
        correctedData: { name: "Cliente A" },
      });

      expect(apiMock.post).toHaveBeenCalledWith("/imports/job-1/retry-row", {
        rowIndex: 5,
        sheetId: "clientes",
        correctedData: { name: "Cliente A" },
      });
    });

    it("downloads the full template from /imports/full-template", async () => {
      const { result } = renderHook(() => useImport({ mode: "full" }), {
        wrapper: wrapperWith(makeQueryClient()),
      });

      await result.current.downloadTemplate.mutateAsync();
      expect(apiMock.downloadData).toHaveBeenCalledWith("/imports/full-template");
    });
  });

  describe("products mode (backward compatible)", () => {
    it("posts to /imports/products by default", async () => {
      const { result } = renderHook(() => useImport(), {
        wrapper: wrapperWith(makeQueryClient()),
      });

      await result.current.startImport.mutateAsync(new File(["x"], "products.xlsx"));
      expect(apiMock.postWithFormData).toHaveBeenCalledWith(
        "/imports/products",
        expect.any(FormData),
      );
    });

    it("downloads the products template from /imports/products/template", async () => {
      const { result } = renderHook(() => useImport(), {
        wrapper: wrapperWith(makeQueryClient()),
      });

      await result.current.downloadTemplate.mutateAsync();
      expect(apiMock.downloadData).toHaveBeenCalledWith("/imports/products/template");
    });

    it("retries a product row without sending a sheetId", async () => {
      const { result } = renderHook(() => useImport(), {
        wrapper: wrapperWith(makeQueryClient()),
      });

      await result.current.startImport.mutateAsync(new File(["x"], "products.xlsx"));
      await waitFor(() => expect(result.current.jobId).toBe("job-1"));
      await result.current.retryRow.mutateAsync({
        rowIndex: 3,
        correctedData: { name: "Coca Cola" },
      });

      const payload = apiMock.post.mock.calls[0][1] as Record<string, unknown>;
      expect(payload.sheetId).toBeUndefined();
    });
  });
});
