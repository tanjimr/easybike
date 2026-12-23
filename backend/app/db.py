import os
from contextlib import contextmanager

import certifi
import pymysql
from dotenv import load_dotenv

load_dotenv()

# Assumed columns. Run `python -m app.db` to compare with the real database.
EXPECTED = {
    "riders": "rider_id full_name phone password_hash role status wallet_balance",
    "plans": "plan_id plan_name price included_swaps validity_days extra_swap_fee is_active",
    "swap_stations": "station_id station_name area status",
    "slots": "slot_id station_id battery_id slot_status",
    "batteries": "battery_id serial_no chemistry capacity_kwh soc_pct status current_rider_id",
    "swaps": "swap_id rider_id station_id returned_soc_pct issued_soc_pct fee_charged swap_status swapped_at",
    "wallet_ledger": "ledger_id rider_id amount tx_type payment_channel balance_after swap_id created_at",
    "swap_disputes": "dispute_id swap_id rider_id reason status created_at",
}


@contextmanager
def db():
    """One connection per unit of work: commit on success, roll back on error."""
    conn = pymysql.connect(
        host=os.environ["DB_HOST"], port=int(os.getenv("DB_PORT", "4000")),
        user=os.environ["DB_USER"], password=os.environ["DB_PASSWORD"],
        database=os.environ["DB_NAME"], charset="utf8mb4", autocommit=False,
        cursorclass=pymysql.cursors.DictCursor, connect_timeout=10,
        ssl_ca=os.getenv("DB_SSL_CA") or certifi.where(),
        ssl_verify_cert=True, ssl_verify_identity=True,
    )
    try:
        with conn.cursor() as cur:
            yield cur
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def rows(cur, sql, args=()):
    cur.execute(sql, args)
    return list(cur.fetchall())


def one(cur, sql, args=()):
    cur.execute(sql, args)
    return cur.fetchone()


if __name__ == "__main__":
    with db() as cur:
        found = rows(cur, "SELECT TABLE_NAME t, COLUMN_NAME c, COLUMN_TYPE y "
                          "FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()")
    for table, cols in EXPECTED.items():
        have = {r["c"]: r["y"] for r in found if r["t"] == table}
        missing = [c for c in cols.split() if c not in have]
        print(f"{table}: {'OK' if not missing else 'MISSING ' + ', '.join(missing)}")
        print("   actual:", ", ".join(f"{c} {y}" for c, y in have.items()))
