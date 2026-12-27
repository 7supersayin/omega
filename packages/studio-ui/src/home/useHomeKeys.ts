// Home's keys (STUDIO-10X §6.2, §10): one concern. Focus starts in the first card's ask box (or its Run) when it is on screen, so typing
// and Enter is a first run; ↑/↓ move between the rows, from the first question that waits over the chats to the agents
// (their cards), Down starts at the first one on the screen when nothing has the keys, and Enter opens the one they are at; `1` `2` `3` send the focused card's first, second or third
// example (as a click on its chip would); `g r` jumps to Recent. Text fields take their own letter keys, but the
// arrows still move between cards and Alt+Shift+M reaches Monitor from an ask box.

import { useEffect, useRef, type RefObject } from "react";
import { keysReach } from "../app/modal-stack.js";
import { touchFirst } from "../input/touch-first.js";

const CARD = ".agent-card";
/** Every row the arrows go to: a question that waits, a chat, an agent, what did not load. */
const ROW = `a.wait-row, a.recent-row, ${CARD}, .attention-summary`;

/** Focuses `cards[index]`'s ask box (or Run) when `primary`, else the card itself. */
export function focusCard(cards: readonly (HTMLElement | null)[], index: number, primary: boolean): void {
  const card = cards[index];
  if (card === null || card === undefined) return;
  const target = primary ? card.querySelector<HTMLElement>("[data-card-primary]") ?? card : card;
  target.focus();
}

export function useHomeKeys(root: RefObject<HTMLElement | null>, ready: boolean): void;
export function useHomeKeys(root: RefObject<HTMLElement | null>, cards: RefObject<(HTMLElement | null)[]>, ready: boolean): void;
export function useHomeKeys(root: RefObject<HTMLElement | null>, second: boolean | RefObject<(HTMLElement | null)[]>, third?: boolean): void {
  const cards = typeof second === "boolean" ? undefined : second;
  const ready = typeof second === "boolean" ? second : Boolean(third);
  const focused = useRef(false);
  // Once the cards are on screen (after signing in too), the first ask box takes focus, unless the person already put it
  // somewhere. Not on a phone or a touch screen: there it would open the on-screen keyboard over the cards.
  useEffect(() => {
    if (!ready || focused.current) return;
    focused.current = true;
    if (touchFirst()) return;
    const active = document.activeElement;
    if (active === null || active === document.body || active === document.documentElement) {
      if (cards !== undefined) focusCard(cards.current ?? [], 0, true);
      else {
        const page = root.current, card = page?.querySelector<HTMLElement>(CARD);
        const box = card?.querySelector<HTMLElement>("[data-card-primary]") ?? card, first = page?.querySelector<HTMLElement>(ROW);
        // Below the window's edge the box would scroll away what waits for the person: then the first row has the keys.
        if (page != null && box != null && box.getBoundingClientRect().bottom > page.getBoundingClientRect().bottom) first?.focus({ preventScroll: true });
        else box?.focus();
      }
    }
  }, [ready, root, cards]);
  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    let pendingG = false;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || !keysReach()) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const inside = element.contains(target);
      if (event.altKey) {
        if (inside && event.shiftKey && event.code === "KeyM") {
          const monitor = document.querySelector<HTMLElement>("[data-testid=monitor-open]");
          if (monitor) { event.preventDefault(); monitor.focus(); }
        }
        return;
      }
      const list = cards !== undefined ? (cards.current ?? []).filter((item): item is HTMLElement => item !== null)
        : [...element.querySelectorAll<HTMLElement>(ROW)];
      const card = cards !== undefined ? (list.find((item) => item.contains(target)) ?? null)
        : (inside ? target.closest<HTMLElement>(ROW) : null);
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step && card) {
        event.preventDefault();
        (list[list.indexOf(card) + step] ?? card).focus();
        return;
      }
      if (step === 1 && target === document.body) {
        // Nothing has the keys yet (a phone, a click beside the rows): Down goes to the first row on the screen.
        const first = list.find((item) => item.getBoundingClientRect().bottom >= element.getBoundingClientRect().top);
        if (first !== undefined) { event.preventDefault(); first.focus(); }
        return;
      }
      if (target.closest("input,textarea,select,[contenteditable]")) return;
      if (card && /^[123]$/.test(event.key)) {
        const chip = card.querySelector<HTMLButtonElement>(`[data-testid=example-chip][data-key="${event.key}"]:not(:disabled)`);
        if (chip !== null) { event.preventDefault(); chip.click(); }
        pendingG = false;
        return;
      }
      if (pendingG && event.key === "r") {
        event.preventDefault();
        element.querySelector<HTMLElement>("[data-testid=recent-row]")?.focus();
      }
      pendingG = event.key === "g";
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [root, cards]);
}
