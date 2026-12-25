import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "../../../gui/web/src/components/ui/chart.jsx";

vi.mock("recharts", async (importOriginal) => {
  const ReactModule = await import("react");
  const actual = await importOriginal();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) =>
      ReactModule.createElement(ReactModule.Fragment, null, children),
  };
});

describe("GUI UI primitives rendering", () => {
  it("renders chart helpers", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ChartContainer,
        { config: { value: { label: "Value", color: "hsl(var(--tw-accent))" } } },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ChartTooltip, {
            content: React.createElement(ChartTooltipContent),
          }),
          React.createElement(ChartTooltipContent, {
            active: true,
            payload: [
              { dataKey: "value", name: "Value", value: 42, color: "hsl(var(--tw-accent))" },
            ],
          }),
        ),
      ),
    );

    expect(html).toContain('data-slot="chart"');
    expect(html).toContain("--color-value");
    expect(html).toContain("Value");
    expect(html).toContain("42");
  });
});
