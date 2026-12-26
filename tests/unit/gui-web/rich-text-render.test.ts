import { describe, expect, it } from "vitest";
import { renderInline, renderRichText, textContent } from "../../../gui/web/src/rendering/text.js";

describe("rich text rendering", () => {
  it("reads message content stored as a string or as parts", () => {
    expect(textContent("Hello")).toBe("Hello");
    expect(textContent([{ text: "Hello" }, { text: "there" }])).toBe("Hello\nthere");
  });

  it("renders level-four markdown headings as h4 elements", () => {
    expect(renderRichText("#### Robinhood Markets (HOOD)")).toContain(
      "<h4>Robinhood Markets (HOOD)</h4>",
    );
  });

  it("renders standalone markdown rules as hr elements", () => {
    expect(renderRichText("First\n\n---\n\nSecond")).toBe("<p>First</p><hr><p>Second</p>");
  });

  it("promotes workflow synthesis labels into spaced markdown sections", () => {
    const html = renderRichText(
      "**BULL THESIS:** Demand remains strong. **BEAR THESIS:** Valuation is elevated. **VERDICT:** Hold. **CORRECTIONS NEEDED:** None.",
    );

    expect(html).toBe(
      "<h3>BULL THESIS</h3><p>Demand remains strong.</p><h3>BEAR THESIS</h3><p>Valuation is elevated.</p><h3>VERDICT</h3><p>Hold.</p><h3>CORRECTIONS NEEDED</h3><p>None.</p>",
    );
  });

  it("keeps a bullet that contains a pipe as a bullet", () => {
    expect(renderRichText("- Trend: up | RSI 61\n- Volume: flat")).toBe(
      "<ul><li>Trend: up | RSI 61</li><li>Volume: flat</li></ul>",
    );
  });

  it("marks numeric markdown-table columns for right-aligned tabular styling", () => {
    const html = renderRichText(
      "| Symbol | Price | Change | Note |\n| --- | ---: | ---: | --- |\n| NVDA | $1,234.50 | +2.50% | Strong |\n| AMD | $165.25 | −1.20% | Watch |",
    );

    expect(html).toContain('<th scope="col"');
    expect(html).toContain('<th scope="col" class="rich-table__numeric">Price</th>');
    expect(html).toContain('<th scope="col" class="rich-table__numeric">Change</th>');
    expect(html).toContain('<td class="rich-table__numeric">$1,234.50</td>');
    expect(html).not.toContain('<th scope="col" class="rich-table__numeric">Symbol</th>');
    expect(html).not.toContain('<th scope="col" class="rich-table__numeric">Note</th>');
  });

  it("keeps a column numeric when placeholder cells like N/A appear", () => {
    const html = renderRichText(
      "| Metric | Value |\n| --- | --- |\n| Current Price | $50.32 |\n| Fundamental Data | N/A |\n| RSI (14D) | 32.8 |",
    );

    expect(html).toContain('<th scope="col" class="rich-table__numeric">Value</th>');
    expect(html).toContain('<td class="rich-table__numeric">$50.32</td>');
    expect(html).toContain('<td class="rich-table__numeric">N/A</td>');
    expect(html).not.toContain('<th scope="col" class="rich-table__numeric">Metric</th>');
  });

  it("renders nothing for a table made only of separator rows", () => {
    expect(renderRichText("Before\n\n|---|---|\n|---|---|\n\nAfter")).toBe(
      "<p>Before</p><p>After</p>",
    );
  });

  it.each([
    [
      "a tight list after its intro",
      "Next steps:\n1. Check P/E\n2. Compare **peers**\n3. Check growth",
      "<p>Next steps:</p><ol><li>Check P/E</li><li>Compare <strong>peers</strong></li><li>Check growth</li></ol>",
    ],
    [
      "items separated by blank lines",
      "1. Check P/E\n\n1. Compare peers\n\n1. Check growth",
      "<ol><li>Check P/E</li><li>Compare peers</li><li>Check growth</li></ol>",
    ],
    [
      "numbering that resumes after a nested bullet list",
      "1. Valuation\n   - P/E\n   - EV/EBITDA\n2) Growth",
      '<ol><li>Valuation</li></ol><ul><li>P/E</li><li>EV/EBITDA</li></ul><ol start="2"><li>Growth</li></ol>',
    ],
    [
      "items whose text continues on an indented line",
      "1. **Valuation**\n   Compare P/E.\n2. **Growth**\n   Check revenue.\n3. **Debt**\n   Look at leverage.",
      "<ol><li><strong>Valuation</strong> Compare P/E.</li><li><strong>Growth</strong> Check revenue.</li><li><strong>Debt</strong> Look at leverage.</li></ol>",
    ],
    [
      "items followed by unindented detail lines",
      "1. Valuation\nCompare P/E.\n2. Growth\nCheck revenue.",
      '<ol><li>Valuation</li></ol><p>Compare P/E.</p><ol start="2"><li>Growth</li></ol><p>Check revenue.</p>',
    ],
    [
      "items followed by an indented paragraph after a blank line",
      "1. Valuation\n\n   Compare P/E.\n2. Growth",
      '<ol><li>Valuation</li></ol><p>Compare P/E.</p><ol start="2"><li>Growth</li></ol>',
    ],
    [
      "a nested numbered list, without renumbering the outer one",
      "1. Valuation\n   1. P/E\n   2. EV/EBITDA\n\n   Compare both.\n2. Growth",
      '<ol><li>Valuation</li></ol><ol><li>P/E</li><li>EV/EBITDA</li></ol><p>Compare both.</p><ol start="2"><li>Growth</li></ol>',
    ],
    [
      "a second list that restarts at 1 after a blank line",
      "1. Valuation\n2. Growth\n\n1. Rates\n2. Demand",
      "<ol><li>Valuation</li><li>Growth</li></ol><ol><li>Rates</li><li>Demand</li></ol>",
    ],
    [
      "a skipped number, without renumbering the item",
      "1. Valuation\n2. Growth\n\n5. Rates\n6. Demand",
      '<ol><li>Valuation</li><li>Growth</li></ol><ol start="5"><li>Rates</li><li>Demand</li></ol>',
    ],
  ])("renders numbered lists: %s", (_case, markdown, html) => {
    expect(renderRichText(markdown)).toBe(html);
  });

  it("keeps an indented continuation line inside its bullet", () => {
    expect(renderRichText("- Valuation is\n  elevated\n- Growth\nOverall, hold.")).toBe(
      "<ul><li>Valuation is elevated</li><li>Growth</li></ul><p>Overall, hold.</p>",
    );
  });

  it("leaves numbers that only look like list markers in the prose", () => {
    expect(renderRichText("Revenue peaked in\n2025. It fell after that.")).toBe(
      "<p>Revenue peaked in 2025. It fell after that.</p>",
    );
    expect(renderRichText("1. Growth\n   Revenue peaked in\n   2025. It fell.\n2. Debt")).toBe(
      "<ol><li>Growth Revenue peaked in 2025. It fell.</li><li>Debt</li></ol>",
    );
    expect(
      renderRichText("1. Growth\n2. Debt\n\n## Outlook\nMargins rise in Q\n3. It holds."),
    ).toBe(
      "<ol><li>Growth</li><li>Debt</li></ol><h3>Outlook</h3><p>Margins rise in Q 3. It holds.</p>",
    );
    expect(renderRichText("1. Growth\n2. Debt\n\n2025. It fell sharply.")).toBe(
      "<ol><li>Growth</li><li>Debt</li></ol><p>2025. It fell sharply.</p>",
    );
    expect(renderRichText("1.5 times sales")).toBe("<p>1.5 times sales</p>");
  });

  it("renders explicit cashtags as entity chips", () => {
    expect(renderInline("Buy $nvda here")).toContain(
      '<button type="button" class="entity-chip" data-symbol="NVDA">$NVDA</button>',
    );
  });

  it("renders bare known uppercase tokens as entity chips", () => {
    expect(renderInline("Compare NVDA and CPI", { knownSymbols: ["NVDA"] })).toContain(
      '<button type="button" class="entity-chip" data-symbol="NVDA">NVDA</button>',
    );
    expect(renderInline("Compare NVDA and CPI", { knownSymbols: ["NVDA"] })).toContain(" and CPI");
  });

  it("does not render chips inside inline code spans", () => {
    expect(renderInline("Use `$NVDA` literally")).toBe("Use <code>$NVDA</code> literally");
  });
});
