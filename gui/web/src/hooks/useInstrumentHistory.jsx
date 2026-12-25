import { useCallback } from "react";
import { useRuntimeTransport } from "../runtime/runtime-transport-context.js";
import { useRequest } from "./useRequest.jsx";

export function useInstrumentHistory(symbol, range) {
  const transport = useRuntimeTransport();
  return useRequest(
    useCallback(
      async () => transport.getInstrumentHistory(symbol, range),
      [symbol, range, transport],
    ),
  );
}
