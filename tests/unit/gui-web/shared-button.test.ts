import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "../../../packages/ui/src/button.jsx";

const Icon = (name: string) => (props: Record<string, unknown>) =>
  React.createElement("svg", { ...props, "data-icon": name });

describe("Button asChild", () => {
  it("renders its icons inside the child link, in order around the label", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Button,
        { asChild: true, prefixIcon: Icon("before"), suffixIcon: Icon("after") },
        React.createElement("a", { href: "https://example.com" }, "Get key"),
      ),
    );

    expect(html).toMatch(
      /^<a [^>]*href="https:\/\/example\.com"[^>]*><svg[^>]*data-icon="before"[^>]*><\/svg>Get key<svg[^>]*data-icon="after"[^>]*><\/svg><\/a>$/,
    );
    expect(html).not.toContain("<button");
  });
});
