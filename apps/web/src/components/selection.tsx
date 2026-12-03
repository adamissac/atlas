"use client";

import { useEffect, useRef } from "react";

export type ShownSelection = { draftId?: string; threadId?: string };

/**
 * A page that shows the first email or conversation without it being in the address bar says so here, so Ask Atlas knows
 * what "this" is. Only when it is really visible: on a phone the list is shown instead and nothing is selected.
 */
export function Shown(sel: ShownSelection) {
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const visible = !!mark.current?.offsetParent;
    (window as unknown as { __atlasShown?: ShownSelection }).__atlasShown = visible ? sel : undefined;
    window.dispatchEvent(new Event("atlas:shown"));
    return () => { (window as unknown as { __atlasShown?: ShownSelection }).__atlasShown = undefined; window.dispatchEvent(new Event("atlas:shown")); };
  }, [sel.draftId, sel.threadId]); // eslint-disable-line react-hooks/exhaustive-deps
  return <span ref={mark} aria-hidden />;
}
