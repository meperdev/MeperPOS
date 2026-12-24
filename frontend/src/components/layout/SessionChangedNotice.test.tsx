import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionChangedNotice } from "./SessionChangedNotice";
import { markSessionChanged, resetSessionChanged } from "@/lib/session";

const TITLE = "Otra persona inició sesión en este navegador";

function renderOverAForm() {
  render(
    <>
      <input aria-label="Descripción" defaultValue="Arriendo de noviembre" />
      <SessionChangedNotice />
    </>
  );
}

describe("SessionChangedNotice (S52)", () => {
  const reload = vi.fn();
  // jsdom has no modal dialogs; in a browser this is what makes the rest of
  // the page inert, so the tests only need to see it asked for.
  const showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });

  beforeEach(() => {
    reload.mockClear();
    showModal.mockClear();
    HTMLDialogElement.prototype.showModal = showModal;
    vi.stubGlobal("location", { reload });
  });

  afterEach(() => {
    cleanup();
    resetSessionChanged();
    vi.unstubAllGlobals();
  });

  it("renders nothing while the session is the tab's own", () => {
    renderOverAForm();

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(showModal).not.toHaveBeenCalled();
  });

  it("comes back when the browser closes it, as the Android back gesture does", () => {
    renderOverAForm();
    act(() => markSessionChanged());
    const dialog = screen.getByRole("alertdialog", { name: TITLE });
    const cancel = new Event("cancel", { cancelable: true });

    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    // Some browsers close it even so.
    fireEvent(dialog, new Event("close"));
    expect(showModal).toHaveBeenCalledTimes(2);
  });

  it("blocks with an announced dialog and leaves what was written on screen", () => {
    renderOverAForm();
    act(() => markSessionChanged());

    const dialog = screen.getByRole("alertdialog", { name: TITLE });
    expect(dialog).toHaveAccessibleDescription(
      "Lo que estabas haciendo aquí ya no se puede guardar. Si necesitas algo de lo que escribiste, anótalo antes de continuar. Si acababas de cobrar, mira en Ventas si la venta quedó registrada antes de cobrarla otra vez."
    );
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("textbox", { name: "Descripción" })).toHaveValue(
      "Arriendo de noviembre"
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it("continues from the keyboard with a full reload", async () => {
    renderOverAForm();
    act(() => markSessionChanged());

    expect(screen.getByRole("button", { name: "Continuar" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("keeps keys away from the page behind, so Escape closes nothing", () => {
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    renderOverAForm();
    act(() => markSessionChanged());

    const passed = fireEvent.keyDown(
      screen.getByRole("button", { name: "Continuar" }),
      { key: "Escape" }
    );

    expect(passed).toBe(false);
    expect(behind).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    window.removeEventListener("keydown", behind);
  });
});
