import { useCallback, useEffect, useState } from "react";
import { useRuntimeTransport } from "../../runtime/runtime-transport-context.js";
import { searchInstruments } from "./instrument-api.js";
import {
  rankInstrumentCandidates,
  resolveInstrumentSearchState,
} from "./instrument-search-helpers.js";

export const DEFAULT_INSTRUMENT_SEARCH_DEBOUNCE_MS = 200;

export function useInstrumentSearch({
  query,
  enabled = true,
  minLength = 1,
  limit = 8,
  debounceMs = DEFAULT_INSTRUMENT_SEARCH_DEBOUNCE_MS,
  initialActiveIndex = 0,
} = {}) {
  const transport = useRuntimeTransport();
  const [searchState, setSearchState] = useState({
    query: "",
    candidates: [],
    activeIndex: initialActiveIndex,
    error: "",
  });
  const trimmedQuery = String(query ?? "").trim();
  const resolved = resolveInstrumentSearchState({
    state: searchState,
    query: trimmedQuery,
    enabled,
    minLength,
    initialActiveIndex,
  });

  useEffect(() => {
    if (!enabled || trimmedQuery.length < minLength) {
      return undefined;
    }

    let disposed = false;
    const timer = window.setTimeout(() => {
      searchInstruments(trimmedQuery, transport)
        .then((items) => {
          if (disposed) return;
          const next = rankInstrumentCandidates(items, trimmedQuery).slice(0, limit);
          setSearchState({
            query: trimmedQuery,
            candidates: next,
            activeIndex: next.length > 0 ? initialActiveIndex : -1,
            error: "",
          });
        })
        .catch((error) => {
          if (!disposed) {
            setSearchState({
              query: trimmedQuery,
              candidates: [],
              activeIndex: initialActiveIndex,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        });
    }, debounceMs);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [debounceMs, enabled, initialActiveIndex, limit, minLength, trimmedQuery, transport]);

  const setCandidates = useCallback(
    (nextCandidates) => {
      setSearchState((current) => ({
        ...current,
        query: trimmedQuery,
        error: "",
        candidates:
          typeof nextCandidates === "function"
            ? nextCandidates(current.candidates)
            : nextCandidates,
      }));
    },
    [trimmedQuery],
  );
  const setActiveIndex = useCallback((nextActiveIndex) => {
    setSearchState((current) => ({
      ...current,
      activeIndex:
        typeof nextActiveIndex === "function"
          ? nextActiveIndex(current.activeIndex)
          : nextActiveIndex,
    }));
  }, []);

  return {
    candidates: resolved.candidates,
    error: enabled && searchState.query === trimmedQuery ? searchState.error : "",
    setCandidates,
    activeIndex: resolved.activeIndex,
    setActiveIndex,
  };
}
