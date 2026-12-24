/*
 * The one scroll lock of the app. Several overlays can hold the page at once and
 * close in any order, so they are counted: the first one locks, the last release
 * unlocks.
 */
let locks = 0;

/** Locks the page scroll and returns the release; releasing twice is harmless. */
export function lockScroll(): () => void {
  if (locks === 0) {
    // Hiding the overflow removes the scrollbar and widens the page behind the
    // overlay: hold its space. Only the first lock still has a scrollbar to measure.
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbar > 0) document.body.style.paddingRight = `${scrollbar}px`;
    document.body.style.overflow = "hidden";
  }
  locks += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks -= 1;
    if (locks === 0) {
      document.body.style.overflow = "unset";
      document.body.style.paddingRight = "";
    }
  };
}
