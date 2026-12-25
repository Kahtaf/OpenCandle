import { forwardRef } from "react";
import { cn } from "./utils.js";

const INPUT_CLASS =
  "flex h-11 w-full rounded-md border border-border bg-card px-4 text-sm text-foreground transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 md:h-9";
const GHOST_CLASS =
  "border-transparent bg-transparent shadow-none focus-visible:ring-0 focus-visible:ring-offset-0";

export const Input = forwardRef(function Input(
  { className, type = "text", variant, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      className={cn(INPUT_CLASS, variant === "ghost" && GHOST_CLASS, className)}
      autoComplete="off"
      {...props}
    />
  );
});
