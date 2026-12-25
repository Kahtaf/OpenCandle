import { useEffect, useState } from "react";

/** Whether a media query matches, kept current as the viewport or preference changes. */
export function useMediaQuery(query) {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && Boolean(window.matchMedia?.(query).matches),
  );
  useEffect(() => {
    const media = window.matchMedia?.(query);
    const onChange = (event) => setMatches(event.matches);
    media?.addEventListener?.("change", onChange);
    return () => media?.removeEventListener?.("change", onChange);
  }, [query]);
  return matches;
}
