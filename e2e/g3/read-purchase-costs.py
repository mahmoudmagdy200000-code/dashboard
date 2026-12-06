"""Read persisted purchase movements and monthly cost from the disposable G3 DB."""
import json
import os
from pathlib import Path
import sqlite3
import sys


def main():
    if os.environ.get("ASSAB_E2E_MODE") != "isolated" or os.environ.get("DB_CONNECTION") != "sqlite":
        raise SystemExit("Requires isolated SQLite")
    fixture = Path(os.environ["ASSAB_E2E_FIXTURE_MANIFEST"]).resolve(strict=True)
    database = Path(os.environ["DB_DATABASE"]).resolve(strict=True)
    if database != fixture.parent / "assab-e2e-g3.sqlite":
        raise SystemExit("Requires the G3 disposable DB beside its fixture manifest")
    tenant, branch, item, period, *options = sys.argv[1:]
    with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as connection:
        connection.row_factory = sqlite3.Row
        scope = tenant, branch, item
        movements = connection.execute(
            """SELECT id, source_id, source_type, movement_type, qty_delta, unit_cost_halalas, total_cost_halalas
               FROM inventory_stock_movements
               WHERE company_id = ? AND branch_id = ? AND item_id = ?
               ORDER BY qty_delta, id""",
            scope,
        )
        monthly = connection.execute(
            """SELECT id, status, revision, opening_qty, opening_value_halalas,
                      purchases_qty, purchases_value_halalas, unit_cost_halalas
               FROM inventory_monthly_costs
               WHERE company_id = ? AND branch_id = ? AND item_id = ? AND year_month = ?""",
            (*scope, period),
        ).fetchone()
        snapshot = {"movements": [dict(row) for row in movements], "monthly": dict(monthly) if monthly else None}
        if options == ["--stock"]:
            stock = connection.execute(
                "SELECT available_quantity FROM branch_inventory WHERE branch_id = ? AND item_id = ?",
                (branch, item),
            ).fetchone()
            snapshot["stock"] = stock["available_quantity"] if stock else None
        print(json.dumps(snapshot))


if __name__ == "__main__":
    main()
