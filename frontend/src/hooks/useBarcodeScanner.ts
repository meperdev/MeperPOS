"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * A reader's pace, averaged over the code and its Enter: no hand sustains it.
 * A single key may come later than that, because a busy till delays one now and
 * then, and missing the scan would leave its digits typed in a field.
 */
const MAX_AVERAGE_GAP_MS = 50;
const MAX_KEY_GAP_MS = 100;
/**
 * A longer silence than that, up to this one, is a reader that stalled (a radio
 * resending a key): the code goes on, but the pace is measured from there. The
 * tail alone would be looked up as another code.
 */
const MAX_STALL_MS = 250;
/** Shorter bursts are shortcuts or quick typing, not a code. */
const MIN_CODE_LENGTH = 4;

type TextField = HTMLInputElement | HTMLTextAreaElement;

interface Burst {
  code: string;
  /** Where the pace is measured from: the first character, or the last stall. */
  pacedFrom: { index: number; at: number };
  /** `timeStamp` of the last character. */
  at: number;
  target: Element | null;
  /** What the field held before the first character, when typed into one. */
  field: { element: TextField; value: string } | null;
}

interface BarcodeScannerOptions {
  onScan: (code: string) => void;
  /** Says whether a burst typed inside this open dialog is the page's to take. */
  ownsDialog: (dialog: Element) => boolean;
}

function startBurst(target: Element | null, startedAt: number): Burst {
  const field =
    target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
      ? { element: target, value: target.value }
      : null;
  return { code: "", pacedFrom: { index: 0, at: startedAt }, at: startedAt, target, field };
}

/**
 * Writes through the native setter and announces it, because React ignores a
 * plain assignment to a controlled field.
 */
function restoreValue({ element, value }: NonNullable<Burst["field"]>) {
  if (element.value === value) return;
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Catches a keyboard-wedge barcode reader wherever the focus is: a fast burst
 * of characters ended by Enter. Characters are never blocked, so typing by hand
 * is never touched; only the Enter of a recognised scan is, and the field the
 * burst landed in gets its value back.
 */
export function useBarcodeScanner(options: BarcodeScannerOptions) {
  // One listener for the life of the page, always answering with the latest
  // render's handlers.
  const optionsRef = useRef(options);
  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    let burst: Burst | null = null;

    const handleKeyDown = (event: KeyboardEvent) => {
      // A reader holds Shift for capitals: it neither adds to a code nor ends it.
      if (event.key === "Shift") return;
      const gap = burst ? event.timeStamp - burst.at : Infinity;
      const running = gap <= MAX_STALL_MS ? burst : null;
      burst = null;
      if (event.ctrlKey || event.altKey || event.metaKey || event.repeat || event.isComposing) return;

      if (event.key.length === 1) {
        burst = running ?? startBurst(event.target instanceof Element ? event.target : null, event.timeStamp);
        if (running && gap > MAX_KEY_GAP_MS) {
          burst.pacedFrom = { index: burst.code.length, at: event.timeStamp };
        }
        burst.code += event.key;
        burst.at = event.timeStamp;
        return;
      }

      if (event.key !== "Enter" || !running || gap > MAX_KEY_GAP_MS) return;
      const { index, at } = running.pacedFrom;
      const paced = running.code.length - index;
      if (paced < MIN_CODE_LENGTH || /\s/.test(running.code)) return;
      if ((event.timeStamp - at) / paced > MAX_AVERAGE_GAP_MS) return;
      const dialog = running.target?.closest('[role="dialog"]');
      if (dialog && !optionsRef.current.ownsDialog(dialog)) return;

      // Capture phase on `window`: the focused button, form or field never sees
      // this Enter.
      event.preventDefault();
      event.stopPropagation();
      if (running.field) restoreValue(running.field);
      optionsRef.current.onScan(running.code);
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, []);
}
