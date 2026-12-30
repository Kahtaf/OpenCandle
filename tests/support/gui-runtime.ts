import { act, createElement, type ReactNode } from "react";
import { RuntimeTransportContext } from "../../gui/web/src/runtime/runtime-transport-context.js";
import { root } from "./dom.js";

/** Renders into the current page root with the given transport and lets effects settle. */
export async function renderWithTransport(transport: unknown, ...children: ReactNode[]) {
  await act(async () =>
    root.render(createElement(RuntimeTransportContext.Provider, { value: transport }, ...children)),
  );
}
