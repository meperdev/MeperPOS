import { afterEach, describe, expect, it, vi } from "vitest";
import { lockScroll } from "./scroll-lock";

const SCROLLBAR = 15;

/** jsdom lays nothing out: the scrollbar is there while the page still scrolls. */
function stubScrollbar(width = SCROLLBAR) {
  return vi
    .spyOn(document.documentElement, "clientWidth", "get")
    .mockImplementation(() =>
      document.body.style.overflow === "hidden"
        ? window.innerWidth
        : window.innerWidth - width,
    );
}

describe("lockScroll", () => {
  const releases: Array<() => void> = [];
  const take = () => {
    const release = lockScroll();
    releases.push(release);
    return release;
  };

  afterEach(() => {
    releases.splice(0).forEach((release) => release());
    vi.restoreAllMocks();
  });

  it("locks the page and gives it back on release", () => {
    const release = take();
    expect(document.body.style.overflow).toBe("hidden");

    release();
    expect(document.body.style.overflow).toBe("unset");
  });

  it.each([
    ["first taken, first released", [0, 1, 2]],
    ["last taken, first released", [2, 1, 0]],
    ["interleaved", [1, 0, 2]],
  ])("stays locked until the last release: %s", (_, order) => {
    const held = [take(), take(), take()];

    held[order[0]]();
    expect(document.body.style.overflow).toBe("hidden");
    held[order[1]]();
    expect(document.body.style.overflow).toBe("hidden");
    held[order[2]]();
    expect(document.body.style.overflow).toBe("unset");
  });

  it("ignores a second release instead of spending another holder's lock", () => {
    const first = take();
    const second = take();

    first();
    first();
    expect(document.body.style.overflow).toBe("hidden");

    second();
    expect(document.body.style.overflow).toBe("unset");
  });

  it("holds the scrollbar's space, measured once before the first lock", () => {
    const clientWidth = stubScrollbar();

    const first = take();
    const second = take();
    expect(document.body.style.paddingRight).toBe("15px");
    expect(clientWidth).toHaveBeenCalledTimes(1);

    first();
    expect(document.body.style.paddingRight).toBe("15px");
    second();
    expect(document.body.style.paddingRight).toBe("");
  });

  it("adds no padding when the page has no scrollbar", () => {
    stubScrollbar(0);

    take();

    expect(document.body.style.overflow).toBe("hidden");
    expect(document.body.style.paddingRight).toBe("");
  });
});
