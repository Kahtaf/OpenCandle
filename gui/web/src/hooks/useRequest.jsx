import { useEffect, useState } from "react";

const PENDING = { snapshot: null, loading: true, error: null };

/**
 * Run an async fetcher and hold its latest result. The fetcher identifies the
 * request, so memoise it with `useCallback`: a new one refetches, hides the
 * previous result at once, and discards a late answer to the old request.
 */
export function useRequest(fetcher) {
  const [state, setState] = useState({ fetcher, ...PENDING });

  useEffect(() => {
    let disposed = false;
    const settle = (result) => {
      if (!disposed) setState({ fetcher, ...PENDING, loading: false, ...result });
    };
    setState({ fetcher, ...PENDING });
    fetcher().then(
      (snapshot) => settle({ snapshot }),
      (err) => settle({ error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      disposed = true;
    };
  }, [fetcher]);

  if (state.fetcher !== fetcher) return PENDING;
  return { snapshot: state.snapshot, loading: state.loading, error: state.error };
}
