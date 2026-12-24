import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AxiosError,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from "axios";
import { AuthProvider, useAuth } from "./AuthContext";
import { ToastProvider } from "./ToastContext";
import HomePage from "@/app/page";
import { api } from "@/lib/api";
import { clearAccessToken, getAccessToken } from "@/lib/session";

const pushMock = vi.fn();
let pathname = "/";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => pathname,
}));

const testUser = {
  id: "user-1",
  email: "ana@example.com",
  name: "Ana Perez",
  role: "ADMIN",
  active: true,
  organizationId: "org-a",
};

/** `undefined` is a request that never got an answer. */
type Outcome = number | undefined;

const calls: string[] = [];
let refreshOutcomes: Outcome[] = [];
let profileOutcomes: Outcome[] = [];

async function adapter(
  config: InternalAxiosRequestConfig
): Promise<AxiosResponse> {
  const url = String(config.url);
  calls.push(url);
  const queue =
    url === "/auth/refresh"
      ? refreshOutcomes
      : url === "/auth/profile"
        ? profileOutcomes
        : [];
  const status = queue.length > 0 ? queue.shift() : 200;
  const data =
    url === "/auth/profile"
      ? testUser
      : { accessToken: "restored-token", user: testUser };
  const response = { status, statusText: "", data, headers: {}, config };
  if (status === 200) return response as AxiosResponse;
  throw new AxiosError(
    "failed",
    AxiosError.ERR_BAD_RESPONSE,
    config,
    {},
    status === undefined ? undefined : (response as AxiosResponse)
  );
}

function Session() {
  const { user, login, logout } = useAuth();
  return (
    <div>
      <span data-testid="user">{user ? user.email : "anonymous"}</span>
      <button onClick={() => void login("ana@example.com", "secret123")}>
        Entrar
      </button>
      <button onClick={logout}>Salir</button>
    </div>
  );
}

function tree(queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider>
          <HomePage />
          <Session />
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

async function wait(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const refreshCalls = () => calls.filter((url) => url === "/auth/refresh").length;
const unverified = () => screen.queryByText("No pudimos verificar tu sesión");

describe("AuthContext - silent restore under transient failures", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    calls.length = 0;
    refreshOutcomes = [];
    profileOutcomes = [];
    pathname = "/";
    api.getAxiosInstance().defaults.adapter = adapter;
    localStorage.setItem("user", JSON.stringify(testUser));
    localStorage.setItem("selectedOrganizationId", "org-a");
    clearAccessToken();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
    clearAccessToken();
  });

  it.each([
    ["the refresh gets no response", [undefined], []],
    ["the refresh is throttled", [429], []],
    ["the profile read fails with a 500", [], [500]],
  ])("restores the session after one retry when %s", async (_label, refresh, profile) => {
    refreshOutcomes = [...refresh];
    profileOutcomes = [...profile];

    render(tree(new QueryClient()));
    await wait(999);
    expect(screen.getByTestId("user")).toHaveTextContent("anonymous");
    expect(pushMock).not.toHaveBeenCalled();

    await wait(1);

    expect(screen.getByTestId("user")).toHaveTextContent("ana@example.com");
    expect(getAccessToken()).toBe("restored-token");
    expect(pushMock).toHaveBeenCalledWith("/dashboard");
    expect(pushMock).not.toHaveBeenCalledWith("/login");
  });

  it("offers Reintentar after three failed attempts, without signing out or showing the page", async () => {
    refreshOutcomes = [503, undefined, 429];

    render(tree(new QueryClient()));
    await wait(3999);
    expect(refreshCalls()).toBe(2);
    expect(unverified()).not.toBeInTheDocument();
    await wait(1);

    expect(refreshCalls()).toBe(3);
    expect(unverified()).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Revisa tu conexión a internet e inténtalo de nuevo."
    );
    expect(screen.queryByTestId("user")).not.toBeInTheDocument();
    expect(pushMock).not.toHaveBeenCalled();
    expect(localStorage.getItem("user")).toBe(JSON.stringify(testUser));
    expect(localStorage.getItem("selectedOrganizationId")).toBe("org-a");

    // Nothing else is attempted until the person asks for it.
    await wait(60_000);
    expect(refreshCalls()).toBe(3);

    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await wait();

    expect(unverified()).not.toBeInTheDocument();
    expect(screen.getByTestId("user")).toHaveTextContent("ana@example.com");
    expect(pushMock).not.toHaveBeenCalledWith("/login");
  });

  it.each([401, 403])("signs out at once when the refresh answers %s", async (status) => {
    refreshOutcomes = [status];

    render(tree(new QueryClient()));
    await wait();

    expect(pushMock).toHaveBeenCalledWith("/login");
    expect(localStorage.getItem("user")).toBeNull();
    expect(screen.getByTestId("user")).toHaveTextContent("anonymous");
    expect(unverified()).not.toBeInTheDocument();
    await wait(60_000);
    expect(refreshCalls()).toBe(1);
  });

  it("does not hold the login form while it retries", async () => {
    // The form is disabled while the session loads: three attempts kept a
    // person who only wants to sign in waiting four seconds.
    pathname = "/login";
    refreshOutcomes = [500, 500, 500];
    render(tree(new QueryClient()));
    await wait();

    expect(refreshCalls()).toBe(1);
    expect(screen.getByTestId("user")).toHaveTextContent("anonymous");

    await wait(60_000);
    expect(refreshCalls()).toBe(1);
  });

  it("leaves the login page usable, and no error screen behind after signing in and out", async () => {
    pathname = "/login";
    refreshOutcomes = [500, 500, 500];
    const queryClient = new QueryClient();
    const view = render(tree(queryClient));
    await wait(4000);

    expect(unverified()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await wait();
    expect(screen.getByTestId("user")).toHaveTextContent("ana@example.com");

    pathname = "/profile";
    view.rerender(tree(queryClient));
    fireEvent.click(screen.getByRole("button", { name: "Salir" }));
    await wait();

    expect(screen.getByTestId("user")).toHaveTextContent("anonymous");
    expect(unverified()).not.toBeInTheDocument();
  });
});
