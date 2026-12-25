import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SettledStamp } from "./SettledStamp";

afterEach(cleanup);

describe("SettledStamp", () => {
  it("is a drawing whose word is read once", () => {
    render(<SettledStamp label="Saldado" testId="stamp" />);

    const stamp = screen.getByTestId("stamp");
    const drawing = stamp.querySelector("svg")!;
    expect(drawing).toHaveAttribute("aria-hidden", "true");
    expect(drawing).toHaveTextContent("SALDADO");
    // Outside the hidden drawing, the word is there once, as written.
    expect(screen.getByText("Saldado")).toHaveClass("sr-only");
  });

  it("follows the theme and gives each stamp its own ink", () => {
    render(
      <>
        <SettledStamp label="Pagado" testId="one" />
        <SettledStamp label="Recibida" testId="two" />
      </>,
    );

    expect(screen.getByTestId("one")).toHaveClass("text-success-text");
    const ids = Array.from(document.querySelectorAll("svg [id]"), (node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
