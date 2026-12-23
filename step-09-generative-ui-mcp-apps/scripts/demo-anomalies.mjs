import { Client } from "pg";

const databaseUrl = process.env.MIGRATION_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("MIGRATION_DATABASE_URL is required to run the anomaly demonstration.");
}

const client = new Client({ connectionString: databaseUrl });
client.on("error", (error) => {
  console.error("PostgreSQL anomaly-demo client emitted an error", { message: error.message });
});

let inTransaction = false;

try {
  await client.connect();
  await client.query("BEGIN");
  inTransaction = true;

  const updateSql = `
    UPDATE staging.flat_sales
    SET customer_email = 'new-buying@northstar.test'
    WHERE order_id = 'SO-2025-0001'
      AND order_line_number = 1
  `;
  await client.query(updateSql);
  const inconsistentCustomer = await client.query(`
    SELECT order_id, order_line_number, customer_name, customer_email
    FROM staging.flat_sales
    WHERE customer_name = 'Northstar Grocers'
    ORDER BY order_id, order_line_number
  `);
  console.log("UPDATE anomaly Ã¢â‚¬â€ one repeated customer detail changed:");
  console.log(updateSql.trim());
  console.log(JSON.stringify(inconsistentCustomer.rows, null, 2));

  await client.query("SAVEPOINT before_customer_only_insert");
  const insertSql = `
    INSERT INTO staging.flat_sales (customer_name, customer_email, customer_city)
    VALUES ('New Market', 'buyer@newmarket.test', 'Lahore')
  `;
  try {
    await client.query(insertSql);
    throw new Error("Expected customer-only insert to violate required order-line columns.");
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "23502")) {
      throw error;
    }
    await client.query("ROLLBACK TO SAVEPOINT before_customer_only_insert");
    console.log("INSERT anomaly Ã¢â‚¬â€ the table rejects storing only a new customer's details:");
    console.log(insertSql.trim());
    console.log(error.message);
  }

  const productBefore = await client.query(`
    SELECT order_id, order_line_number, product_name, product_category, unit_price
    FROM staging.flat_sales
    WHERE order_id = 'SO-2025-0072'
      AND order_line_number = 2
  `);
  const deleteSql = `
    DELETE FROM staging.flat_sales
    WHERE order_id = 'SO-2025-0072'
      AND order_line_number = 2
    RETURNING product_name, product_category, unit_price
  `;
  const deletedProduct = await client.query(deleteSql);
  const remainingProduct = await client.query(`
    SELECT COUNT(*)::int AS remaining_rows_for_product
    FROM staging.flat_sales
    WHERE product_name = 'Seasonal counter display'
  `);
  console.log("DELETE anomaly Ã¢â‚¬â€ deleting the only sale also removes the only stored product details:");
  console.log(JSON.stringify(productBefore.rows, null, 2));
  console.log(deleteSql.trim());
  console.log(JSON.stringify(deletedProduct.rows, null, 2));
  console.log(JSON.stringify(remainingProduct.rows, null, 2));
  await client.query("ROLLBACK");
  inTransaction = false;
  console.log("Demonstration rolled back; the dev branch data is unchanged.");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Could not run anomaly demonstration: ${message}`);
  process.exitCode = 1;
} finally {
  if (inTransaction) {
    await client.query("ROLLBACK").catch((error) => {
      console.error("Could not roll back anomaly demonstration", { message: error.message });
      process.exitCode = 1;
    });
  }
  await client.end().catch((error) => {
    console.error("Could not close PostgreSQL anomaly-demo client", { message: error.message });
    process.exitCode = 1;
  });
}
