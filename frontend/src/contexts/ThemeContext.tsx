"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { safeGetItem, safeSetItem } from "@/lib/utils";
import { PWA_THEME_COLOR_DARK, PWA_THEME_COLOR_LIGHT } from "@/lib/pwa";

type Theme = "light" | "dark";

interface ThemeContextType {
  theme: Theme;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

/**
 * Repaints the `theme-color` meta tags with the theme that is actually active.
 *
 * Next emits a light/dark pair driven by `prefers-color-scheme` (see
 * `buildPwaViewport`), which is the best it can do before React runs. After
 * that the in-app toggle outranks the OS preference, so every tag — media pair
 * included — carries the active theme's `--background`. The media attributes
 * stay in place: they are what the next cold first paint reads.
 *
 * Writing only what differs is what makes the head observer below terminate:
 * its own write is a mutation too, and a second pass finds nothing to change.
 */
function applyThemeColor(theme: Theme): void {
  const color =
    theme === "dark" ? PWA_THEME_COLOR_DARK : PWA_THEME_COLOR_LIGHT;
  document.querySelectorAll('meta[name="theme-color"]').forEach((tag) => {
    if (tag.getAttribute("content") !== color) tag.setAttribute("content", color);
  });
}

// The boot preference is a snapshot, not a live OS subscription. Once the
// user toggles, the provider owns the selection (also when storage is blocked).
const subscribeToBoot = () => () => {};
const serverTheme = () => null;
function readBootTheme(): Theme {
  const saved = safeGetItem("theme");
  if (saved === "light" || saved === "dark") return saved;
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const boot = useSyncExternalStore(subscribeToBoot, readBootTheme, serverTheme);
  const [selection, setSelection] = useState<Theme | null>(null);
  const theme = selection ?? boot;

  useLayoutEffect(() => {
    if (theme === null) return;
    const root = document.documentElement;
    if (root.classList.contains("dark") === (theme === "dark")) return;

    root.setAttribute("data-theme-switching", "");
    root.classList.toggle("dark", theme === "dark");
    // Leave the override in place for the repaint, not for the next interaction.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => root.removeAttribute("data-theme-switching"));
    });
    return () => {
      cancelAnimationFrame(frame);
      root.removeAttribute("data-theme-switching");
    };
  }, [theme]);

  useEffect(() => {
    if (theme === null) return;
    safeSetItem("theme", theme);
    applyThemeColor(theme);

    /**
     * Next re-emits the viewport metadata on every client-side navigation, which
     * puts the boot media pair back and would leave a dark session with a light
     * status bar. Watching the head keeps the active theme authoritative — at
     * every route, not only at mount — and costs nothing while it is unchanged.
     */
    const observer = new MutationObserver(() => applyThemeColor(theme));
    observer.observe(document.head, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setSelection((prev) => ((prev ?? readBootTheme()) === "dark" ? "light" : "dark"));
  }, []);

  const value = useMemo(() => ({ theme: theme ?? "light", toggleTheme }), [theme, toggleTheme]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return context;
}
