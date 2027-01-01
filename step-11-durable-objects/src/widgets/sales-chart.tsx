import { App, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { z } from "zod";

const SalesSummarySchema = z.object({
  orderCount: z.number().int(),
  unitsSold: z.string(),
  revenueCents: z.string(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  groupBy: z.enum(["month", "product", "customer"]).nullable(),
  breakdown: z.array(z.object({
    label: z.string(),
    orderCount: z.number().int(),
    unitsSold: z.string(),
    revenueCents: z.string(),
  }).strict()).max(25),
  hasMoreBreakdown: z.boolean(),
}).strict();

type SalesSummary = z.infer<typeof SalesSummarySchema>;

const app = new App(
  { name: "Stockroom Sales Chart", version: "1.0.0" },
  {},
  { autoResize: true },
);

function formatAmount(cents: string): string {
  const amount = Number(cents);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount / 100)
    : "Unavailable";
}

function SalesChartWidget() {
  const [summary, setSummary] = useState<SalesSummary>();
  const [message, setMessage] = useState("Waiting for sales summary data.");

  useEffect(() => {
    const handleResult = (result: Parameters<NonNullable<typeof app.ontoolresult>>[0]) => {
      if (result.isError) {
        setMessage("The sales summary could not be loaded.");
        return;
      }

      const parsed = SalesSummarySchema.safeParse(result.structuredContent);
      if (!parsed.success) {
        setMessage("The server returned an unexpected sales summary.");
        return;
      }

      setSummary(parsed.data);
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

  if (!summary) {
    return <p role="status">{message}</p>;
  }

  const largestRevenue = Math.max(
    1,
    ...summary.breakdown.map((row) => Number(row.revenueCents) || 0),
  );

  return (
    <main>
      <header>
        <p className="eyebrow">Stockroom sales</p>
        <h1>Sales overview</h1>
        <p>{summary.startDate ?? "All dates"} – {summary.endDate ?? "present"}</p>
      </header>
      <section className="totals" aria-label="Sales totals">
        <article><span>Revenue</span><strong>{formatAmount(summary.revenueCents)}</strong></article>
        <article><span>Orders</span><strong>{summary.orderCount.toLocaleString()}</strong></article>
        <article><span>Units sold</span><strong>{Number(summary.unitsSold).toLocaleString()}</strong></article>
      </section>
      {summary.breakdown.length > 0 ? (
        <section aria-label={`Revenue by ${summary.groupBy ?? "category"}`}>
          <h2>{summary.groupBy ? `Revenue by ${summary.groupBy}` : "Revenue breakdown"}</h2>
          <ol className="chart">
            {summary.breakdown.map((row) => {
              const revenue = Number(row.revenueCents) || 0;
              const width = Math.max(2, (revenue / largestRevenue) * 100);
              return (
                <li key={row.label}>
                  <div className="chart-label">
                    <span>{row.label}</span>
                    <strong>{formatAmount(row.revenueCents)}</strong>
                  </div>
                  <div
                    className="bar-track"
                    role="img"
                    aria-label={`${row.label}: ${formatAmount(row.revenueCents)} revenue`}
                  >
                    <div className="bar" style={{ width: `${width}%` }} />
                  </div>
                  <small>{row.orderCount.toLocaleString()} orders · {Number(row.unitsSold).toLocaleString()} units</small>
                </li>
              );
            })}
          </ol>
          {summary.hasMoreBreakdown && <p className="note">More groups are available from the sales tool.</p>}
        </section>
      ) : (
        <p className="note">Ask for a breakdown by month, product, or customer to compare revenue.</p>
      )}
      <p className="status" role="status">{message}</p>
    </main>
  );
}

const styles = document.createElement("style");
styles.textContent = `
  :root{color-scheme:light dark;--ink:var(--color-text-primary,#20242b);--muted:var(--color-text-secondary,#68707d);--line:var(--color-border-default,#dfe3e8);--accent:var(--color-background-info,#3b82f6)}
  :root[data-theme="dark"]{--ink:var(--color-text-primary,#f3f4f6);--muted:var(--color-text-secondary,#aab1bd);--line:var(--color-border-default,#3a414c);--accent:var(--color-background-info,#60a5fa)}
  body{color:var(--ink)}main{padding:16px;box-sizing:border-box}header p,.eyebrow,.note,.status,small{color:var(--muted)}h1{font-size:20px;margin:2px 0}h2{font-size:15px;margin:20px 0 10px}.eyebrow{text-transform:uppercase;letter-spacing:.08em;font-size:11px;margin:0}.totals{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:18px 0}.totals article{border:1px solid var(--line);border-radius:10px;padding:12px;min-width:0}.totals span,.totals strong{display:block}.totals span{font-size:12px;color:var(--muted)}.totals strong{font-size:18px;margin-top:5px;overflow-wrap:anywhere}.chart{list-style:none;padding:0;margin:0}.chart li{padding:10px 0;border-bottom:1px solid var(--line)}.chart-label{display:flex;justify-content:space-between;gap:12px}.bar-track{height:8px;border-radius:4px;background:var(--line);margin:7px 0;overflow:hidden}.bar{height:100%;border-radius:4px;background:var(--accent)}small{font-size:12px}.note,.status{font-size:13px}
`;
document.head.append(styles);

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing MCP widget root element.");
}
createRoot(rootElement).render(<SalesChartWidget />);
