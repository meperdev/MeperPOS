import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

const useProfileMock = vi.fn();

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/ui/Card", () => ({
  Card: ({ children }: { children: ReactNode }) => (
    <section data-testid="card">{children}</section>
  ),
}));

vi.mock("@/hooks/useProfile", () => ({
  useProfile: () => useProfileMock(),
  useUpdateProfile: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useChangePassword: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-1", name: "Ana Admin", email: "ana@negocio.com", role: "ADMIN" },
  }),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

import ProfilePage from "./page";

const account = {
  id: "user-1",
  name: "Ana Admin",
  email: "ana@negocio.com",
  role: "ADMIN",
};

afterEach(() => {
  cleanup();
  useProfileMock.mockReset();
});

describe("Perfil, cuenta", () => {
  it("fills the form with the account that arrives after the first render", async () => {
    // The form copied the account once, before it had loaded: name and email
    // stayed empty, and saving a new name asked for the email again.
    const arrived = { ...account, name: "Ana Nueva", email: "nueva@negocio.com" };
    useProfileMock.mockReturnValue({ data: undefined, isLoading: true });
    const { rerender } = render(<ProfilePage />);
    useProfileMock.mockReturnValue({ data: arrived, isLoading: false });
    rerender(<ProfilePage />);

    const name = screen.getByLabelText(/Nombre completo/);
    expect(name).toHaveValue(arrived.name);
    expect(screen.getByLabelText(/Correo electrónico/)).toHaveValue(arrived.email);

    fireEvent.change(name, { target: { value: "" } });
    expect(name).toHaveValue("");
  });

  it("shows the status the account reports", () => {
    useProfileMock.mockReturnValue({
      data: { ...account, active: true },
      isLoading: false,
    });

    render(<ProfilePage />);

    expect(screen.getByText("Activo")).toBeInTheDocument();
  });

  it("shows no status the account does not report", () => {
    useProfileMock.mockReturnValue({ data: account, isLoading: false });

    render(<ProfilePage />);

    expect(screen.queryByText("Activo")).not.toBeInTheDocument();
  });

  it("says the profile request failed and retries it", async () => {
    const refetch = vi.fn();
    useProfileMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    });

    render(<ProfilePage />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "No se pudo cargar tu perfil.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("holds its three blocks in the shared card", () => {
    useProfileMock.mockReturnValue({ data: account, isLoading: false });

    render(<ProfilePage />);

    expect(screen.getAllByTestId("card")).toHaveLength(3);
  });
});
