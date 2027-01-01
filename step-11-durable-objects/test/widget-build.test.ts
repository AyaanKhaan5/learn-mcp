import { describe, expect, it } from "vitest";
import { widgetResources } from "../src/generated/widgets";

describe("built MCP widget resources", () => {
  it("ships the sales chart as self-contained inline HTML", () => {
    const html = widgetResources["ui://stockroom/sales-chart.html"];

    expect(html).toContain('<div id="root"></div>');
    expect(html).toMatch(/<script>[\s\S]+<\/script>/);
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<script[^>]+type=["']module["']/i);
  });

  it("ships the orders table as self-contained inline HTML", () => {
    const html = widgetResources["ui://stockroom/orders-table.html"];

    expect(html).toContain('<div id="root"></div>');
    expect(html).toMatch(/<script>[\s\S]+<\/script>/);
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<script[^>]+type=["']module["']/i);
  });

  it("ships the order form with the host-mediated create_order call", () => {
    const html = widgetResources["ui://stockroom/order-form.html"];

    expect(html).toContain("callServerTool");
    expect(html).toContain("create_order");
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<script[^>]+type=["']module["']/i);
  });
});
