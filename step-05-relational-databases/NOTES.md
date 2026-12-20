Live `/mcp` URL: https://learn-mcp-step-05.ayangood49.workers.dev/mcp

# Step 05 notes

## Tables, rows and keys in this database

A **table** is a named collection of records about one kind of thing. For example, `customers` stores one row per customer. A **row** is one record in that table, such as Northstar Grocers. A **column** is one fact about each record, such as `city`.

A **primary key** identifies a row. In this step it includes `org_id`, so an ID is only meaningful inside its company: an order is identified by `(org_id, order_id)`. A **foreign key** points to a row in another table. The foreign keys also include `org_id`, so an order belonging to one company cannot refer to another company's customer.

The staging data is a full year of order lines. In `staging.flat_sales`, the key is `(order_id, order_line_number)`. Each row repeats order, customer and product facts. A few rows also put multiple products in one `product_name` cell.

## Why the flat table has anomalies

Run `npm run db:anomalies` to replay these examples in a transaction that is rolled back at the end:

- **Update anomaly.** The customer's email is repeated on every order line. Changing only order `SO-2025-0001`, line 1, to `new-buying@northstar.test` leaves the customer's other lines with the old email. The demonstration found one changed copy and eleven stale copies.
- **Insert anomaly.** A customer cannot be inserted without inventing an order ID, line number and product, because those columns are required in the flat table. The attempted customer-only insert fails its `NOT NULL` constraints.
- **Delete anomaly.** Deleting order `SO-2025-0072`, line 2, also removes the only stored details for `Seasonal counter display`. The flat table has nowhere else to preserve the product.

## Normalizing one form at a time

### First normal form: one value per cell

**Rule:** each cell contains one value of its kind, and each row represents one item rather than a repeating group.

**What breaks it:** `product_name` contains three semicolon-separated bundles in `staging.flat_sales`: `Thermal label roll; shipping tape`, `Storage bin; shelf label holder`, and `Kraft mailer pack; bubble wrap`. Their `product_category` and `unit_price` cells describe the bundle rather than each product.

**Migration 0003:** `0003_1nf_atomic_sales_lines.sql` creates `staging.flat_sales_1nf`, keeping `(order_id, order_line_number)` as its key but splitting those three known bundles into separate lines. Each new line gets its own product name, category and price; the original single-product rows pass through unchanged. The migration maps the bundle prices to their known component prices, so splitting is based on the source data's meaning rather than a generic string split. The result has 147 atomic lines.

### Second normal form: depend on the whole key

**Rule:** when a table has a composite key, every non-key fact must depend on the whole key, not only one part.

**What breaks it:** in `staging.flat_sales_1nf`, the key is `(order_id, order_line_number)`, but `order_date`, `customer_name`, `customer_email` and `customer_city` describe the order and depend on `order_id` alone. Repeating them for every line creates update anomalies.

**Migration 0004:** `0004_2nf_order_headers_and_lines.sql` creates `staging.sales_2nf_orders`, keyed by `order_id`, for the order date and customer details. It creates `staging.sales_2nf_order_items`, keyed by `(order_id, order_line_number)`, for each product, category, price and quantity. A foreign key connects each line to its order. Product and category facts remain on the line for now; 3NF will give them their own tables.

### Third normal form: store facts with the thing they describe

**Rule:** a non-key fact belongs with the key that identifies the thing it describes; it should not depend on another non-key fact.

**What breaks it:** in the 2NF order headers, customer name, email and city describe the customer, not the order. In the 2NF order items, a product's name and category describe the product, while a category's name describes the category. Keeping those facts on every order or line repeats them and allows contradictory edits.

**Migration 0005:** `0005_3nf_tenant_sales_tables.sql` creates the final `customers`, `categories`, `products`, `orders` and `order_items` tables. It moves the demo rows into them under `org_id = 'demo-stockroom'`, then removes the empty interim `sales_*` tables from migration 0002. The staging tables remain available for comparing the source shapes.

The loaded demo has 12 customers, 8 categories, 11 products, 72 orders and 147 order lines. The initial `products.current_price_cents` values are derived from the highest observed demo line price for each product; they are catalogue examples, not a rewrite of the historical line prices.

`unit_price_cents` deliberately stays on `order_items`. It is the price actually charged on that historical line. `products.current_price_cents` is the current catalogue price; changing it must not rewrite last year's sale. The order-item price is therefore an intentional, meaningful snapshot rather than an accidental duplicate.

### Constraints and tenant boundaries

Every final table has a non-null `org_id` with a check that it is not blank. Each table's primary key includes that company ID. Every foreign key includes the same `org_id`, so Postgres itself rejects cross-company references. The tables also use `NOT NULL`, `CHECK` and `UNIQUE` constraints for required values, positive quantities and line numbers, non-negative prices, and company-scoped customer emails, product names, SKUs and category names.

The demo data is available to read-only sales tools, but it does not automatically appear in another company. An authenticated admin can call `copy_demo_sales`; the tool takes no company or user ID argument and gets the destination company from the verified identity. It copies in foreign-key order inside one transaction, does nothing for already-copied rows, and rejects attempts to copy into the demo company. This keeps the sample usable without letting the caller choose another tenant.

## Final entity relationship diagram

```mermaid
erDiagram
    CATEGORIES {
        text org_id PK
        uuid category_id PK
        text name UK
    }
    CUSTOMERS {
        text org_id PK
        uuid customer_id PK
        text name
        text email UK
        text city
    }
    PRODUCTS {
        text org_id PK
        uuid product_id PK
        uuid category_id FK
        text sku UK
        text name UK
        int current_price_cents
    }
    ORDERS {
        text org_id PK
        text order_id PK
        uuid customer_id FK
        date order_date
    }
    ORDER_ITEMS {
        text org_id PK
        text order_id PK, FK
        smallint order_line_number PK
        uuid product_id FK
        int quantity
        int unit_price_cents
    }

    CATEGORIES ||--o{ PRODUCTS : "org_id, category_id"
    CUSTOMERS ||--o{ ORDERS : "org_id, customer_id"
    ORDERS ||--|{ ORDER_ITEMS : "org_id, order_id"
    PRODUCTS ||--o{ ORDER_ITEMS : "org_id, product_id"
```

The `UK` markers above mean unique within `org_id`, not globally unique. `ORDER_ITEMS` has one row per order line; its composite primary key is `(org_id, order_id, order_line_number)`.

## Verification

| Check | Result | Evidence |
|---|---|---|
| Unit tests | PASS | 16 of 16 passed |
| TypeScript typecheck | PASS | `npm run typecheck` passed |
| Live Neon 1NF | PASS | `flat_sales_1nf` has 147 rows |
| Live Neon 2NF | PASS | 72 normalized orders and 147 order items |
| Live `describe_schema` | PASS | 9 tables returned; primary and foreign-key columns are arrays |
| Live `top_products` comparison | PASS | `resultsMatch: true`, 11 flat rows, 11 normalized rows, 0 differences |
| Tenant isolation | PASS | An unknown `org_id` returned 0 orders, 0 units and 0 revenue cents |
| Foreign-key isolation | PASS | Public schema has 4 foreign keys; cross-company customer insert is rejected with PostgreSQL `23503` |
| Deployed Worker | PASS | Worker version `5171ae43-e7f3-46dd-bc63-3ee1ef5960d5` |
| MCP authentication | PASS | Missing and invalid bearer tokens return `401` |

The live MCP endpoint was checked for OAuth metadata and bearer-token enforcement. Production data was not modified during verification. Authenticated tool calls require a valid client OAuth session, so those calls were not fabricated or run without credentials.

## Reflection

- What I learned: Neon relational design, first through third normal form, tenant-scoped primary and foreign keys, and how MCP tool output schemas validate structured database results.
- What was hard, and how I got past it: The `describe_schema` key and referenced-column fields could arrive in PostgreSQL array representations, and `compare_designs` compared raw flat rows instead of atomic 1NF rows. I normalized the array values in the server and changed the flat comparison source to `staging.flat_sales_1nf`.
- What I will learn next on my own: How to test authenticated MCP tool calls with a real OAuth session and confirm results in Claude and ChatGPT.
