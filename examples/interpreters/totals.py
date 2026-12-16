"""Sum orders in SQLite and write a zlib-compressed JSON report."""

import asyncio
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import zlib


def totals(source):
  orders = json.loads(source.read_text(encoding="utf-8"))
  db = sqlite3.connect(":memory:")
  try:
    db.execute("CREATE TABLE orders (item TEXT, quantity INTEGER)")
    db.executemany("INSERT INTO orders VALUES (?, ?)", orders)
    return list(db.execute("SELECT item, sum(quantity) FROM orders GROUP BY item ORDER BY item"))
  finally:
    db.close()


async def main(source, destination):
  rows = await asyncio.to_thread(totals, source)
  report = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
  destination.write_bytes(zlib.compress(report))
  print(hashlib.sha256(report).hexdigest())


if __name__ == "__main__":
  if len(sys.argv) != 3:
    sys.exit("Use python totals.py orders.json totals.z")
  asyncio.run(main(Path(sys.argv[1]), Path(sys.argv[2])))
