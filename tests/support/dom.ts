import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** The current test's page root. Live bindings: read them inside a test, after `usePageRoot()`. */
export let container: HTMLDivElement;
export let root: Root;

export function mountRoot() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
}

/**
 * Gives every test a fresh React root on the page, then unmounts it, empties the page and restores
 * spies. Call it after the file's own hooks so it mounts last and unmounts first.
 */
export function usePageRoot() {
  beforeEach(mountRoot);
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });
}

/** `usePageRoot()` plus what the chat page needs from a browser: storage, scrolling and an API. */
export function useChatPage() {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({}), { headers: { "content-type": "application/json" } }),
        ),
    );
    // jsdom has no layout, so the transcript scroller needs these before it can mount.
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.scrollTo = vi.fn() as unknown as Element["scrollTo"];
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  usePageRoot();
}

export function render(element: ReactNode) {
  act(() => root.render(element));
}

export function query<T extends Element>(selector: string): T | null {
  return document.body.querySelector<T>(selector);
}

export function queryAll<T extends Element>(selector: string): T[] {
  return [...document.body.querySelectorAll<T>(selector)];
}

export function buttonNamed(text: string) {
  return queryAll<HTMLButtonElement>("button").find(
    (button) => button.textContent?.trim() === text,
  );
}

export function click(element: Element | null | undefined) {
  act(() => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** Types into a controlled field: React ignores a plain `.value =` assignment. */
export function setValue(
  input: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  value: string,
) {
  act(() => {
    if (!input) return;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
