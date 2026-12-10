import { renderToStaticMarkup } from "react-dom/server";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import RootLayout from "./layout";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "font-test" }) }));

describe("theme before hydration", () => {
  it.each([
    ["dark", false, true], ["light", true, false], [null, true, true],
    ["unavailable", true, true],
  ])("applies stored %s with dark OS preference %s in the document head", (saved, osDark, expected) => {
    // Render the real head without mounting the client provider tree.
    const head = RootLayout({ children: null }).props.children[0];
    const html = new DOMParser().parseFromString(renderToStaticMarkup(head), "text/html");
    const script = html.head.querySelector("script:not([src]):not([defer]):not([async])");
    expect(script).not.toBeNull();
    runInNewContext(script!.textContent!, {
      document: html,
      localStorage: { getItem: () => { if (saved === "unavailable") throw Error(); return saved; } },
      matchMedia: () => ({ matches: osDark }),
    });
    expect(html.documentElement.classList.contains("dark")).toBe(expected);
  });
});
