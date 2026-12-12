import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PlanLimitsStatus } from "@/types";

const state = vi.hoisted(() => ({
  role: "ADMIN" as string,
  organization: { status: "ACTIVE" } as { status: string } | null,
  planLimits: undefined as PlanLimitsStatus | undefined,
  planLimitsOptions: undefined as { enabled?: boolean } | undefined,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-1", role: state.role },
    organization: state.organization,
  }),
}));

vi.mock("@/hooks/usePlanLimits", () => ({
  usePlanLimits: (options?: { enabled?: boolean }) => {
    state.planLimitsOptions = options;
    return { data: state.planLimits };
  },
}));

import { PlanLimitBanner } from "./PlanLimitBanner";

const sitesMustChoose: PlanLimitsStatus = {
  organizationId: "org-1",
  limits: [
    {
      type: "locations",
      current: 3,
      limit: 2,
      exceeded: true,
      warningAt: 2,
      mustChoose: true,
    },
  ],
};

beforeEach(() => {
  state.role = "ADMIN";
  state.organization = { status: "ACTIVE" };
  state.planLimits = undefined;
  state.planLimitsOptions = undefined;
});

afterEach(cleanup);

describe("PlanLimitBanner — sites over the plan limit (S12)", () => {
  it("shows an ADMIN the blocking sites banner linking to Sedes", () => {
    state.planLimits = sitesMustChoose;
    render(<PlanLimitBanner />);

    expect(screen.getByText(/más sedes que las que permite tu plan/i)).toBeInTheDocument();
    expect(screen.getByText(/solo opera la sede principal/i)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /elegir sedes/i });
    expect(link).toHaveAttribute("href", "/locations");
  });

  it("lets the ADMIN dismiss the sites banner", async () => {
    const user = userEvent.setup();
    state.planLimits = sitesMustChoose;
    render(<PlanLimitBanner />);

    await user.click(
      screen.getByRole("button", { name: /descartar aviso de sedes/i }),
    );

    expect(screen.queryByRole("link", { name: /elegir sedes/i })).toBeNull();
  });

  it("does not show the sites banner to a cashier", () => {
    state.role = "CASHIER";
    state.planLimits = sitesMustChoose;
    render(<PlanLimitBanner />);

    expect(screen.queryByRole("link", { name: /elegir sedes/i })).toBeNull();
    expect(state.planLimitsOptions?.enabled).toBe(false);
  });

  it("shows nothing when the sites limit does not require a choice", () => {
    state.planLimits = {
      organizationId: "org-1",
      limits: [
        {
          type: "locations",
          current: 2,
          limit: 2,
          exceeded: true,
          warningAt: 2,
          mustChoose: false,
        },
      ],
    };
    render(<PlanLimitBanner />);

    expect(screen.queryByRole("link", { name: /elegir sedes/i })).toBeNull();
  });

  it("shows the suspended banner with its copy and danger styling", () => {
    state.organization = { status: "SUSPENDED" };
    const { container } = render(<PlanLimitBanner />);

    expect(screen.getByText(/Tu organización está/)).toBeInTheDocument();
    expect(screen.getByText(/suspendida/)).toBeInTheDocument();
    expect(
      screen.getByText(/Solo puedes consultar datos/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Contacta al administrador para reactivarla/i),
    ).toBeInTheDocument();
    const danger = container.querySelector('[class*="border-danger"]');
    expect(danger).not.toBeNull();
    expect(danger?.className).toContain("border-danger/30");
    expect(danger?.className).toContain("bg-danger/10");
    expect(danger?.className).toContain("text-danger-text");
    expect(screen.queryByText(/vencida/i)).toBeNull();
  });

  it("keeps the past-due subscription banner (preserve)", () => {
    state.organization = { status: "PAST_DUE" };
    render(<PlanLimitBanner />);

    expect(screen.getByText(/vencida/i)).toBeInTheDocument();
  });
});
