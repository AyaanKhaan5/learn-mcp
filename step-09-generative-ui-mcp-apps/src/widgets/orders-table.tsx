import { App, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { z } from "zod";

const OrdersPageSchema = z.object({
  orders: z.array(z.object({
    orderId: z.string(),
    orderDate: z.string(),
    customerId: z.uuid(),
    customerName: z.string(),
    lineCount: z.number().int().nonnegative(),
    unitsSold: z.string(),
    revenueCents: z.string(),
  }).strict()).max(50),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
}).strict();

type OrdersPage = z.infer<typeof OrdersPageSchema>;

const app = new App(
  { name: "Stockroom Orders Table", version: "1.0.0" },
  {},
  { autoResize: true },
);

function formatRevenue(cents: string): string {
  const amount = Number(cents);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount / 100)
    : "Unavailable";
}

function OrdersTableWidget() {
  const [page, setPage] = useState<OrdersPage>();
  const [message, setMessage] = useState("Waiting for orders.");

  useEffect(() => {
    const handleResult = (result: Parameters<NonNullable<typeof app.ontoolresult>>[0]) => {
      if (result.isError) {
        setMessage("Orders could not be loaded.");
        return;
      }

      const parsed = OrdersPageSchema.safeParse(result.structuredContent);
      if (!parsed.success) {
        setMessage("The server returned an unexpected orders page.");
        return;
      }

      setPage(parsed.data);
      setMessage("");
    };

    const handleHostContext = (context: Parameters<NonNullable<typeof app.onhostcontextchanged>>[0]) => {
      document.documentElement.dataset.theme = context.theme ?? "light";
      if (context.styles?.variables) {
        applyHostStyleVariables(context.styles.variables);
      }
    };

    app.ontoolresult = handleResult;
    app.onhostcontextchanged = handleHostContext;
    void app.connect()
      .then(() => handleHostContext(app.getHostContext() ?? {}))
      .catch(() => setMessage("Could not connect to the MCP Apps host."));

    return () => {
      app.ontoolresult = undefined;
      app.onhostcontextchanged = undefined;
    };
  }, []);

  if (!page) {
    return <p role="status">{message}</p>;
  }

  return (
    <main>
      <header>
        <div>
          <p className="eyebrow">Stockroom sales</p>
          <h1>Orders</h1>
        </div>
        <p className="page-count">
          {page.orders.length.toLocaleString()} orders on this page
        </p>
      </header>
      {page.orders.length === 0 ? (
        <p className="empty" role="status">No orders match these filters.</p>
      ) : (
        <div className="table-scroll" role="region" aria-label="Orders" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Date</th>
                <th scope="col">Customer</th>
                <th scope="col">Lines</th>
                <th scope="col">Units</th>
                <th scope="col">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {page.orders.map((order) => (
                <tr key={order.orderId}>
                  <th scope="row">{order.orderId}</th>
                  <td>{order.orderDate}</td>
                  <td className="customer">{order.customerName}</td>
                  <td className="number">{order.lineCount.toLocaleString()}</td>
                  <td className="number">{Number(order.unitsSold).toLocaleString()}</td>
                  <td className="number">{formatRevenue(order.revenueCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <footer>
        <span>Revenue is shown in the company’s configured currency.</span>
        {page.hasMore && <span>More results are available; ask for the next page.</span>}
      </footer>
      <p className="status" role="status">{message}</p>
    </main>
  );
}

const styles = document.createElement("style");
styles.textContent = `
  :root{color-scheme:light dark;--ink:var(--color-text-primary,#20242b);--muted:var(--color-text-secondary,#68707d);--line:var(--color-border-default,#dfe3e8);--surface:var(--color-background-secondary,#f7f8fa)}
  :root[data-theme="dark"]{--ink:var(--color-text-primary,#f3f4f6);--muted:var(--color-text-secondary,#aab1bd);--line:var(--color-border-default,#3a414c);--surface:var(--color-background-secondary,#242932)}
  body{color:var(--ink)}main{padding:14px;box-sizing:border-box}header{display:flex;align-items:end;justify-content:space-between;gap:12px;margin-bottom:12px}.eyebrow{margin:0 0 3px;color:var(--muted);font-size:11px;letter-spacing:.08em;text-transform:uppercase}h1{font-size:19px;margin:0}.page-count,footer,.status,.empty{color:var(--muted);font-size:12px}.page-count{margin:0}.table-scroll{max-width:100%;overflow:auto;border:1px solid var(--line);border-radius:8px}table{width:100%;min-width:660px;border-collapse:collapse;font-size:13px}th,td{padding:9px 10px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}thead{background:var(--surface);color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.04em}tbody tr:last-child th,tbody tr:last-child td{border-bottom:0}tbody th{font-weight:600}.customer{max-width:220px;overflow:hidden;text-overflow:ellipsis}.number{text-align:right;font-variant-numeric:tabular-nums}footer{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px;margin-top:9px}.empty{padding:18px 4px}.status{margin:0}
`;
document.head.append(styles);

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing MCP widget root element.");
}
createRoot(rootElement).render(<OrdersTableWidget />);
