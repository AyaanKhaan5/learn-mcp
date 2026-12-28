import { App, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { createRoot } from "react-dom/client";
import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";

const OrderFormSeedSchema = z.object({
  orderId: z.string().max(64),
  customerId: z.string(),
  orderDate: z.iso.date(),
}).strict();

const CreateOrderInputSchema = z.object({
  orderId: z.string().trim().min(1).max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Use letters, numbers, dots, underscores or hyphens; begin with a letter or number."),
  customerId: z.uuid(),
  orderDate: z.iso.date(),
  items: z.array(z.object({
    productId: z.uuid(),
    quantity: z.number().int().min(1).max(10_000),
  }).strict()).min(1).max(50),
}).strict().superRefine(({ items }, context) => {
  const seenProducts = new Set<string>();
  items.forEach((item, index) => {
    if (seenProducts.has(item.productId)) {
      context.addIssue({
        code: "custom",
        path: ["items", index, "productId"],
        message: "Each product may appear once; combine its quantity on one line.",
      });
    }
    seenProducts.add(item.productId);
  });
});

const CreateOrderOutputSchema = z.object({
  orderId: z.string(),
  orderDate: z.string(),
  customerId: z.uuid(),
  lineCount: z.number().int().positive(),
  unitsSold: z.number().int().positive(),
  revenueCents: z.string(),
}).strict();

type FormItem = { productId: string; quantity: number };
type OrderFormSeed = z.infer<typeof OrderFormSeedSchema>;

const app = new App(
  { name: "Stockroom Order Form", version: "1.0.0" },
  {},
  { autoResize: true },
);

function OrderFormWidget() {
  const [seed, setSeed] = useState<OrderFormSeed>({
    orderId: "",
    customerId: "",
    orderDate: new Date().toISOString().slice(0, 10),
  });
  const [items, setItems] = useState<FormItem[]>([{ productId: "", quantity: 1 }]);
  const [connected, setConnected] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("Connect to the MCP Apps host to submit an order.");

  useEffect(() => {
    const handleResult = (result: Parameters<NonNullable<typeof app.ontoolresult>>[0]) => {
      if (result.isError) {
        setMessage("The order form could not be prepared.");
        return;
      }

      const parsed = OrderFormSeedSchema.safeParse(result.structuredContent);
      if (!parsed.success) {
        setMessage("The server returned unexpected order form defaults.");
        return;
      }

      setSeed(parsed.data);
      setMessage("Review the details, then submit to create the order.");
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
      .then(() => {
        setConnected(true);
        handleHostContext(app.getHostContext() ?? {});
        setMessage("Review the details, then submit to create the order.");
      })
      .catch(() => setMessage("Could not connect to the MCP Apps host."));

    return () => {
      app.ontoolresult = undefined;
      app.onhostcontextchanged = undefined;
    };
  }, []);

  const updateItem = (index: number, patch: Partial<FormItem>) => {
    setItems((current) => current.map((item, itemIndex) =>
      itemIndex === index ? { ...item, ...patch } : item,
    ));
  };

  const submitOrder = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = CreateOrderInputSchema.safeParse({ ...seed, items });
    if (!parsed.success) {
      setMessage(parsed.error.issues[0]?.message ?? "Check the order details and try again.");
      return;
    }

    setSubmitting(true);
    setMessage("Submitting order for server validation...");
    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: parsed.data,
      });
      if (result.isError) {
        setMessage(result.content.find((block) => block.type === "text")?.text ?? "The server could not create this order.");
        return;
      }

      const created = CreateOrderOutputSchema.safeParse(result.structuredContent);
      if (!created.success) {
        console.error("create_order returned an unexpected result", created.error);
        setMessage("The server response did not match the order confirmation format.");
        return;
      }
      setMessage(
        `Created order ${created.data.orderId}: ${created.data.lineCount} line(s), ${created.data.unitsSold.toLocaleString()} unit(s).`,
      );
    } catch (error) {
      console.error("create_order host call failed", error);
      setMessage("The order could not be submitted. Check the connection and try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main>
      <header>
        <p className="eyebrow">Stockroom sales</p>
        <h1>Create an order</h1>
        <p>No order is created until you submit this form.</p>
      </header>
      <form onSubmit={submitOrder}>
        <label>
          Order ID
          <input
            required
            maxLength={64}
            pattern="[A-Za-z0-9][A-Za-z0-9._-]*"
            value={seed.orderId}
            onChange={(event) => setSeed((current) => ({ ...current, orderId: event.target.value }))}
          />
        </label>
        <label>
          Customer ID
          <input
            required
            type="text"
            value={seed.customerId}
            placeholder="Customer UUID"
            onChange={(event) => setSeed((current) => ({ ...current, customerId: event.target.value }))}
          />
        </label>
        <label>
          Order date
          <input
            required
            type="date"
            value={seed.orderDate}
            onChange={(event) => setSeed((current) => ({ ...current, orderDate: event.target.value }))}
          />
        </label>

        <section className="items" aria-label="Order items">
          <div className="items-heading">
            <h2>Products</h2>
            <button
              type="button"
              disabled={items.length >= 50}
              onClick={() => setItems((current) => [...current, { productId: "", quantity: 1 }])}
            >
              Add product
            </button>
          </div>
          {items.map((item, index) => (
            <div className="item-row" key={index}>
              <label>
                Product ID
                <input
                  required
                  type="text"
                  value={item.productId}
                  placeholder="Product UUID"
                  onChange={(event) => updateItem(index, { productId: event.target.value })}
                />
              </label>
              <label>
                Quantity
                <input
                  required
                  type="number"
                  min={1}
                  max={10_000}
                  step={1}
                  value={item.quantity}
                  onChange={(event) => updateItem(index, { quantity: Number(event.target.value) })}
                />
              </label>
              {items.length > 1 && (
                <button type="button" className="remove" onClick={() => setItems((current) => current.filter((_, itemIndex) => itemIndex !== index))}>
                  Remove
                </button>
              )}
            </div>
          ))}
        </section>

        <button className="submit" type="submit" disabled={!connected || submitting}>
          {submitting ? "Submitting..." : "Review and create order"}
        </button>
      </form>
      <p className="status" role="status" aria-live="polite">{message}</p>
    </main>
  );
}

const styles = document.createElement("style");
styles.textContent = `
  :root{color-scheme:light dark;--ink:var(--color-text-primary,#20242b);--muted:var(--color-text-secondary,#68707d);--line:var(--color-border-default,#dfe3e8);--surface:var(--color-background-secondary,#f7f8fa);--accent:var(--color-background-info,#3b82f6)}
  :root[data-theme="dark"]{--ink:var(--color-text-primary,#f3f4f6);--muted:var(--color-text-secondary,#aab1bd);--line:var(--color-border-default,#3a414c);--surface:var(--color-background-secondary,#242932);--accent:var(--color-background-info,#60a5fa)}
  body{color:var(--ink)}main{padding:16px;box-sizing:border-box}header p,.eyebrow,.status{color:var(--muted)}h1{font-size:20px;margin:2px 0}h2{font-size:15px;margin:0}.eyebrow{font-size:11px;letter-spacing:.08em;text-transform:uppercase;margin:0}form{display:grid;gap:12px}label{display:grid;gap:5px;font-size:13px;font-weight:600}input{box-sizing:border-box;width:100%;min-height:38px;padding:8px 10px;color:var(--ink);background:var(--surface);border:1px solid var(--line);border-radius:6px;font:inherit}.items{border-top:1px solid var(--line);padding-top:12px}.items-heading{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}.item-row{display:grid;grid-template-columns:minmax(0,1fr) 120px auto;align-items:end;gap:8px;margin:10px 0}.item-row label{min-width:0}button{min-height:36px;padding:7px 12px;color:var(--ink);background:var(--surface);border:1px solid var(--line);border-radius:6px;font:inherit;cursor:pointer}button:disabled{opacity:.55;cursor:not-allowed}.submit{background:var(--accent);border-color:transparent;color:var(--color-text-primary,#fff);font-weight:600}.remove{font-size:12px}.status{font-size:13px;overflow-wrap:anywhere}
  @media(max-width:520px){.item-row{grid-template-columns:minmax(0,1fr) 88px}.remove{grid-column:2;justify-self:end}}
`;
document.head.append(styles);

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing MCP widget root element.");
}
createRoot(rootElement).render(<OrderFormWidget />);
