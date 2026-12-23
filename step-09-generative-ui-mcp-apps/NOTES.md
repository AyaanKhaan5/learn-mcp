Live MCP URL: https://learn-mcp-step-09.ayangood49.workers.dev/mcp

# Step 09 notes

## Deployment

- Deployed the Step 09 Worker on 2026-12-24.
- This deployment includes the SalesChart, OrdersTable, OrderForm, and intent-specific tool descriptions.
- The unauthenticated MCP initialize probe returned HTTP 401 with an OAuth challenge. Sign in through the client before using the protected tools.

## Widget and tool behavior

- `get_sales_summary` opens the **SalesChart** at `ui://stockroom/sales-chart.html`. It shows aggregate revenue, order counts, units, and a breakdown when requested by month, product, or customer.
- `list_orders` opens the **OrdersTable** at `ui://stockroom/orders-table.html`. It renders the current page of up to 50 individual orders and indicates when another page is available.
- `open_order_form` opens the **OrderForm** at `ui://stockroom/order-form.html`. Opening it only prepares the form; it does not create an order.
- On submit, the OrderForm calls `create_order` through the MCP Apps host using `app.callServerTool`. `create_order` is app-only, so the model does not invoke the write directly.
- The widgets use standard `@modelcontextprotocol/ext-apps` APIs, inline self-contained bundles, host theme context, responsive styles, and no client-specific widget APIs.

## Validation completed

- `npm run typecheck` passed.
- `npm test` passed: 51 tests across 9 test files.
- `npm run deploy` completed successfully.
- `npm run deploy -- --dry-run` also verified that all widget bundles are included in the Worker deployment bundle.
- Tests cover resource registration and MIME type, tool-to-widget links, the safe order-form launcher, the app-only create tool, and self-contained widget resources.

## Client test checklist

Connect the live endpoint and complete OAuth in each client. Use a bootcamp-only company; run `copy_demo_sales` as an admin if sample sales data is needed.

### Rendering

- In Claude web, Claude Desktop, and ChatGPT, ask: “Show revenue and units sold by month for this year in a chart.” Confirm the SalesChart shows totals and month bars.
- Ask: “List individual orders from 2026-10-01 through 2026-10-31 in a table, up to 10 rows.” Confirm the OrdersTable shows order, date, customer, line count, units, and revenue.
- Ask: “Open a new-order form so I can enter a customer, date, product IDs, and quantities. Don’t create the order until I submit it.” Confirm the OrderForm opens without creating a row.

### Theming and layout

- Check each widget in light and dark mode. Text, controls, borders, and chart bars should remain readable.
- Resize the client window or widget frame. Confirm the OrdersTable can scroll horizontally and that content is not clipped.
- If theme changes cannot be applied while a widget is open, close and reopen it in the new theme.

### Tool callbacks and data

- Try blank fields, malformed UUIDs, zero quantity, and duplicate product IDs in the OrderForm. Confirm validation is shown and no order is created.
- Use a unique order ID plus valid customer and product IDs from the same company, submit once, and confirm the success status.
- Ask to list the new order. Confirm it appears in the OrdersTable.
- Retry with the same order ID and confirm the server rejects the duplicate without creating another order.
- Use a date range with no matching orders and confirm the table empty state and chart no-breakdown state.

### Client differences to note

- Claude web connects to the HTTPS endpoint as a remote connector and completes OAuth in the browser.
- Claude Desktop currently uses the `mcp-remote` command/args configuration with `--transport http-only` for this remote endpoint. It may cache UI resources; fully quit and relaunch Desktop after a widget resource change.
- ChatGPT connects to the same endpoint as a custom MCP server through ChatGPT Plugins (developer mode).
- The server and widgets are shared. Frame dimensions, theme-token availability, OAuth prompts, and presentation can differ by host; check each client rather than expecting pixel-identical rendering.

## Not yet verified manually

The endpoint deployment and automated checks passed, but the client UI checklist above still needs to be run manually in Claude web, Claude Desktop, and ChatGPT.

Do not add secret values, tokens, or credentials to this file.
