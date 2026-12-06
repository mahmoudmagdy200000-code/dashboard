"""Expire one authenticated fixture access token in the disposable G3 database."""
import json
import os
from pathlib import Path
import sqlite3
import sys

fixture = Path(os.environ["ASSAB_E2E_FIXTURE_MANIFEST"]).resolve(strict=True)
database = Path(os.environ["DB_DATABASE"]).resolve(strict=True)
if (
    os.environ.get("ASSAB_E2E_MODE") != "isolated"
    or os.environ.get("DB_CONNECTION") != "sqlite"
    or database != fixture.parent / "assab-e2e-g3.sqlite"
):
    raise SystemExit("Requires the disposable G3 SQLite fixture")

token_id, user_id, company_id = sys.argv[1:]
if not token_id.isdecimal() or json.loads(fixture.read_text())["companyId"] != company_id:
    raise SystemExit("Requires an access token ID in the primary fixture tenant")

with sqlite3.connect(database.as_uri() + "?mode=rw", uri=True) as connection:
    update = connection.execute(
        """UPDATE personal_access_tokens SET expires_at = '2000-01-01 00:00:00'
           WHERE id = ? AND tokenable_id = ? AND name = 'access'
             AND EXISTS (SELECT 1 FROM asab_users WHERE id = ? AND company_id = ?)""",
        (int(token_id), user_id, user_id, company_id),
    )
    if update.rowcount != 1:
        raise SystemExit("Expected exactly one synthetic access token")
