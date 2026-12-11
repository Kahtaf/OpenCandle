import type { RouterOutput } from "./router-types.js";
import type { ExtractedEntities } from "./types.js";

/**
 * The entities a dispatched workflow runs on: the router's entities, with the
 * symbols of its `symbol`/`symbols` slots first when the slots list more
 * (minus symbols a diagnostic dropped). Dispatch and the router's cost-basis
 * check both read the workflow's entities through this function.
 */
export function workflowEntities(output: RouterOutput): ExtractedEntities {
  const entities: ExtractedEntities = { ...output.entities, symbols: output.entities.symbols };
  if (entities.budget === undefined && typeof output.slots.budget?.value === "number") {
    entities.budget = output.slots.budget.value;
  }
  const dropped = droppedSymbols(output);
  const slotSymbols = symbolsFromSlots(output).filter((symbol) => !dropped.has(symbol));
  if (slotSymbols.length > 0 && slotSymbols.length > entities.symbols.length) {
    entities.symbols = [...new Set([...slotSymbols, ...entities.symbols])];
  }
  return entities;
}

/**
 * The holding an option workflow runs on: the held symbol, else the first
 * symbol. The one definition of the underlying; the slot resolver and the
 * cost-basis check both call it.
 */
export function optionUnderlying(entities: ExtractedEntities): string | undefined {
  return entities.heldSymbol ?? entities.symbols[0];
}

function droppedSymbols(output: RouterOutput): Set<string> {
  const dropped = new Set<string>();
  for (const diagnostic of output.diagnostics) {
    if (diagnostic.code !== "symbol_dropped") continue;
    const token = diagnostic.details?.token;
    if (typeof token === "string" && token.trim() !== "") dropped.add(token.toUpperCase());
  }
  return dropped;
}

function symbolsFromSlots(output: RouterOutput): string[] {
  const symbols: string[] = [];
  const symbol = output.slots.symbol?.value;
  if (typeof symbol === "string" && symbol.trim() !== "") symbols.push(symbol.toUpperCase());
  const symbolList = output.slots.symbols?.value;
  if (Array.isArray(symbolList)) {
    for (const value of symbolList) {
      if (typeof value === "string" && value.trim() !== "") symbols.push(value.toUpperCase());
    }
  }
  return symbols;
}
