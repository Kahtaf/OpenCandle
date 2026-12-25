import { Slot, Slottable } from "@radix-ui/react-slot";
import { Children, cloneElement, isValidElement } from "react";
import { buttonVariants } from "./button-variants.js";
import { Tooltip } from "./tooltip.jsx";
import { cn } from "./utils.js";

export function Button({
  className,
  variant,
  size,
  rounded,
  asChild = false,
  icon: Icon,
  prefixIcon: PrefixIcon,
  suffixIcon: SuffixIcon,
  tooltip,
  children,
  ...props
}) {
  const Comp = asChild ? Slot : "button";
  const button = (
    <Comp className={cn(buttonVariants({ variant, size, rounded }), className)} {...props}>
      {PrefixIcon ? (
        <PrefixIcon className="button-icon" aria-hidden="true" focusable="false" strokeWidth={2} />
      ) : null}
      {Icon ? (
        <Icon className="button-icon" aria-hidden="true" focusable="false" strokeWidth={2} />
      ) : asChild ? null : (
        normalizeIconChildren(children)
      )}
      {asChild ? <Slottable>{children}</Slottable> : null}
      {SuffixIcon ? (
        <SuffixIcon className="button-icon" aria-hidden="true" focusable="false" strokeWidth={2} />
      ) : null}
    </Comp>
  );
  return tooltip ? <Tooltip content={tooltip}>{button}</Tooltip> : button;
}

function normalizeIconChildren(children) {
  return Children.map(children, (child) => {
    if (!isValidElement(child) || !looksLikeIcon(child)) return child;
    return cloneElement(child, {
      "aria-hidden": child.props["aria-hidden"] ?? "true",
      className: cn("button-icon", child.props.className),
      focusable: child.props.focusable ?? "false",
      strokeWidth: child.props.strokeWidth ?? 2,
    });
  });
}

function looksLikeIcon(child) {
  return (
    typeof child.type !== "string" ||
    child.props?.size != null ||
    child.props?.strokeWidth != null ||
    child.props?.absoluteStrokeWidth != null
  );
}
