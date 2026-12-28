import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { useBarcodeScanner } from "./useBarcodeScanner";

const onScan = vi.fn();
const onClick = vi.fn();
const onSubmit = vi.fn();
const onChange = vi.fn();

function Harness() {
  useBarcodeScanner({
    onScan,
    ownsDialog: (dialog) => dialog.getAttribute("aria-label") === "Propio",
  });
  const [value, setValue] = useState("12");
  return (
    <>
      <button type="button" onClick={onClick}>
        Agregar
      </button>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <input
          aria-label="Campo"
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
            setValue(event.target.value);
          }}
        />
      </form>
      <textarea aria-label="Notas" defaultValue="hola" />
      <div role="dialog" aria-label="Propio">
        <input aria-label="En el propio" />
      </div>
      <div role="dialog" aria-label="Ajeno">
        <input aria-label="En el ajeno" />
      </div>
    </>
  );
}

// The reader is told apart by the time between keys, so the test owns the clock.
let keyGap = 5;
let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  keyGap = 5;
  let clock = 0;
  const times = new WeakMap<Event, number>();
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(function (this: Event) {
    if (!times.has(this)) times.set(this, (clock += keyGap));
    return times.get(this)!;
  });
  user = userEvent.setup();
  render(<Harness />);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Campo" });

describe("useBarcodeScanner", () => {
  it("takes a burst typed over a focused button without clicking it", async () => {
    screen.getByRole("button", { name: "Agregar" }).focus();

    await user.keyboard("7701234567890{Enter}");

    expect(onScan).toHaveBeenCalledExactlyOnceWith("7701234567890");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("gives a field back its value, through React, and does not submit", async () => {
    await user.click(field());

    await user.keyboard("77012345{Enter}");

    expect(onScan).toHaveBeenCalledExactlyOnceWith("77012345");
    expect(field()).toHaveValue("12");
    expect(onChange).toHaveBeenLastCalledWith("12");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("gives a text area back its value", async () => {
    const notes = screen.getByRole("textbox", { name: "Notas" });
    await user.click(notes);

    await user.keyboard("77012345{Enter}");

    expect(onScan).toHaveBeenCalledExactlyOnceWith("77012345");
    expect(notes).toHaveValue("hola");
  });

  it("keeps the code of a reader that shifts for capitals", async () => {
    await user.keyboard("{Shift>}AB{/Shift}-001{Enter}");

    expect(onScan).toHaveBeenCalledExactlyOnceWith("AB-001");
  });

  it("leaves slow typing and its Enter alone", async () => {
    keyGap = 200;
    await user.click(field());

    await user.keyboard("77012345{Enter}");

    expect(onScan).not.toHaveBeenCalled();
    expect(field()).toHaveValue("1277012345");
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  // One late key must not turn a scan into digits typed in a quantity.
  it("takes a burst that stumbles once", async () => {
    await user.click(field());

    await user.keyboard("7701");
    keyGap = 90;
    await user.keyboard("2");
    keyGap = 5;
    await user.keyboard("345{Enter}");

    expect(onScan).toHaveBeenCalledExactlyOnceWith("77012345");
    expect(field()).toHaveValue("12");
  });

  // A radio that resends a key: the tail alone would be another product's code.
  it("keeps the whole code of a burst that stalls", async () => {
    await user.click(field());

    await user.keyboard("77012");
    keyGap = 220;
    await user.keyboard("3");
    keyGap = 5;
    await user.keyboard("45678{Enter}");

    expect(onScan).toHaveBeenCalledExactlyOnceWith("77012345678");
    expect(field()).toHaveValue("12");
  });

  it("leaves what was typed before the scan out of the code", async () => {
    await user.click(field());

    keyGap = 300;
    await user.keyboard("3*");
    keyGap = 5;
    await user.keyboard("77012345{Enter}");

    expect(onScan).toHaveBeenCalledExactlyOnceWith("77012345");
    expect(field()).toHaveValue("123*");
  });

  // An amount typed on the number pad by a quick hand.
  it("leaves fast typing by hand alone", async () => {
    keyGap = 70;
    await user.click(field());

    await user.keyboard("50000{Enter}");

    expect(onScan).not.toHaveBeenCalled();
    expect(field()).toHaveValue("1250000");
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it.each([
    ["fewer than four characters", "123{Enter}"],
    ["a text with spaces", "arroz blanco{Enter}"],
    ["a burst broken by another key", "7701{ArrowLeft}23{Enter}"],
    ["a shortcut", "{Control>}7701234{/Control}{Enter}"],
  ])("is not a scan: %s", async (_case, keys) => {
    await user.click(field());

    await user.keyboard(keys);

    expect(onScan).not.toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("starts over after a pause, so only the last burst is the code", async () => {
    await user.keyboard("1111");
    keyGap = 300;
    await user.keyboard("7");
    keyGap = 5;
    await user.keyboard("702{Enter}");

    expect(onScan).toHaveBeenCalledExactlyOnceWith("7702");
  });

  it("leaves a burst in a foreign dialog untouched", async () => {
    const foreign = screen.getByRole("textbox", { name: "En el ajeno" });
    await user.click(foreign);

    await user.keyboard("77012345{Enter}");

    expect(onScan).not.toHaveBeenCalled();
    expect(foreign).toHaveValue("77012345");
  });

  it("takes a burst in a dialog the page owns", async () => {
    const own = screen.getByRole("textbox", { name: "En el propio" });
    await user.click(own);

    await user.keyboard("77012345{Enter}");

    expect(onScan).toHaveBeenCalledExactlyOnceWith("77012345");
    expect(own).toHaveValue("");
  });

  it("stops listening when the page is gone", async () => {
    cleanup();

    await user.keyboard("77012345{Enter}");

    expect(onScan).not.toHaveBeenCalled();
  });
});
