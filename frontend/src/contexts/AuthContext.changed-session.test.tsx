import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AxiosResponse, InternalAxiosRequestConfig } from "axios";
import { AuthProvider, useAuth } from "./AuthContext";
import { ToastProvider } from "./ToastContext";
import { api } from "@/lib/api";
import {
  clearAccessToken,
  markSessionChanged,
  resetSessionChanged,
} from "@/lib/session";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => "/expenses",
}));

const testUser = {
  id: "user-a",
  email: "ana@example.com",
  name: "Ana Perez",
  role: "ADMIN",
  active: true,
  organizationId: "org-a",
};

const calls: string[] = [];

async function adapter(
  config: InternalAxiosRequestConfig
): Promise<AxiosResponse> {
  const url = String(config.url);
  calls.push(url);
  const data = url === "/auth/profile" ? testUser : { accessToken: "token-a" };
  return { status: 200, statusText: "OK", data, headers: {}, config };
}

function Page() {
  const { user, logout } = useAuth();
  return (
    <div>
      <span data-testid="user">{user ? user.email : "anonymous"}</span>
      <button onClick={logout}>Salir</button>
    </div>
  );
}

describe("AuthContext - another person signed in on this browser (S52)", () => {
  beforeEach(() => {
    calls.length = 0;
    pushMock.mockClear();
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute("open", "");
    };
    api.getAxiosInstance().defaults.adapter = adapter;
    clearAccessToken();
  });

  afterEach(() => {
    cleanup();
    resetSessionChanged();
    clearAccessToken();
    localStorage.clear();
  });

  it("shows the notice and never signs the other person out", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <AuthProvider>
            <Page />
          </AuthProvider>
        </ToastProvider>
      </QueryClientProvider>
    );
    await waitFor(() =>
      expect(screen.getByTestId("user")).toHaveTextContent("ana@example.com")
    );
    calls.length = 0;
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    act(() => markSessionChanged());
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByText("Salir"));
    });

    expect(calls).toEqual([]);
    expect(pushMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("user")).toHaveTextContent("ana@example.com");
    expect(localStorage.getItem("user")).toBe(JSON.stringify(testUser));
  });
});
