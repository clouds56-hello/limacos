const { DatabaseSync } = require("node:sqlite");
const { parentPort, workerData } = require("node:worker_threads");

const db = new DatabaseSync(":memory:");
try {
  db.exec("CREATE TABLE orders (item TEXT, quantity INTEGER)");
  const insert = db.prepare("INSERT INTO orders VALUES (?, ?)");
  for (const [item, quantity] of workerData) insert.run(item, quantity);
  const query = db.prepare("SELECT item, sum(quantity) AS total FROM orders GROUP BY item ORDER BY item");
  parentPort.postMessage(query.all().map(({ item, total }) => [item, total]));
} finally {
  db.close();
}
