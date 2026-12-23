import os
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal

import bcrypt
import jwt
import pymysql
from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .db import db, one, rows
from .schemas import Login, Register, TopUp

SECRET = os.environ["JWT_SECRET"]
if len(SECRET) < 32:
    raise RuntimeError("JWT_SECRET must be at least 32 characters")
TTL = int(os.getenv("JWT_EXPIRE_MINUTES", "720"))

app = FastAPI(title="EasyBike Swap API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip().rstrip("/") for o in os.getenv("FRONTEND_ORIGIN", "http://localhost:5173").split(",")],
    allow_methods=["GET", "POST"], allow_headers=["Authorization", "Content-Type"],
)
bearer = HTTPBearer(auto_error=False)
PROFILE = "rider_id, full_name, phone, role, status, wallet_balance"


def session(user):
    token = jwt.encode({"sub": str(user["rider_id"]), "role": user["role"],
                        "exp": datetime.now(timezone.utc) + timedelta(minutes=TTL)},
                       SECRET, algorithm="HS256")
    user.pop("password_hash", None)
    return {"access_token": token, "token_type": "bearer", "user": user}


def current_user(cred: HTTPAuthorizationCredentials | None = Depends(bearer)):
    try:
        claims = jwt.decode(cred.credentials if cred else "", SECRET, algorithms=["HS256"],
                            options={"require": ["sub", "exp"]})
        rider_id = int(claims["sub"])
    except (jwt.PyJWTError, ValueError):
        raise HTTPException(401, "Please sign in again")
    with db() as cur:  # re-read so suspension and role changes apply immediately
        user = one(cur, f"SELECT {PROFILE} FROM riders WHERE rider_id=%s", (rider_id,))
    if not user:
        raise HTTPException(401, "Account not found")
    if user["status"] == "SUSPENDED":
        raise HTTPException(403, "Account suspended")
    return user


def admin(user=Depends(current_user)):
    if user["role"] != "ADMIN":
        raise HTTPException(403, "Admin access required")
    return user

@app.get("/")
def root():
  return {
      "service": "EasyBike Swap API",
      "docs": "/docs",
      "health": "/health",
  }

@app.get("/health")
def health():
    return {"ok": True}


@app.post("/auth/register", status_code=201)
def register(body: Register):
    hashed = bcrypt.hashpw(body.password.encode(), bcrypt.gensalt()).decode()
    try:
        with db() as cur:
            if one(cur, "SELECT rider_id FROM riders WHERE phone=%s FOR UPDATE", (body.phone,)):
                raise HTTPException(409, "Phone number already registered")
            cur.execute("INSERT INTO riders (full_name, phone, password_hash, role, status, wallet_balance) "
                        "VALUES (%s,%s,%s,'RIDER','ACTIVE',0.00)", (body.full_name, body.phone, hashed))
            user = one(cur, f"SELECT {PROFILE} FROM riders WHERE rider_id=%s", (cur.lastrowid,))
    except pymysql.err.IntegrityError:
        raise HTTPException(409, "Phone number already registered")
    return session(user)


@app.post("/auth/login")
def login(body: Login):
    with db() as cur:
        user = one(cur, f"SELECT {PROFILE}, password_hash FROM riders WHERE phone=%s", (body.phone,))
    try:
        ok = bool(user) and bcrypt.checkpw(body.password.encode(), user["password_hash"].encode())
    except ValueError:
        ok = False
    if not ok:
        raise HTTPException(401, "Wrong phone number or password")
    if user["status"] == "SUSPENDED":
        raise HTTPException(403, "Account suspended")
    return session(user)


@app.get("/stations")
def stations(area: str | None = None,
             status: Literal["ONLINE", "MAINTENANCE", "OFFLINE"] | None = None):
    where, args = ["1=1"], []
    if area:
        where.append("s.area LIKE %s")
        args.append(f"%{area}%")
    if status:
        where.append("s.status=%s")
        args.append(status)
    with db() as cur:
        return rows(cur, "SELECT s.station_id, s.station_name, s.area, s.status, "
                    "COALESCE(SUM(l.slot_status='READY'),0) ready_slots, "
                    "COALESCE(SUM(l.slot_status='CHARGING'),0) charging_slots, COUNT(l.slot_id) total_slots "
                    "FROM swap_stations s LEFT JOIN slots l ON l.station_id=s.station_id "
                    f"WHERE {' AND '.join(where)} GROUP BY s.station_id, s.station_name, s.area, s.status ORDER BY s.station_name", args)


@app.get("/plans")
def plans():
    with db() as cur:
        return rows(cur, "SELECT plan_id, plan_name, price, included_swaps, validity_days, extra_swap_fee "
                         "FROM plans WHERE is_active=1 ORDER BY price")


@app.get("/me")
def me(user=Depends(current_user)):
    return user


@app.get("/me/battery")
def my_battery(user=Depends(current_user)):
    with db() as cur:
        return one(cur, "SELECT serial_no, chemistry, capacity_kwh, soc_pct, status FROM batteries "
                        "WHERE current_rider_id=%s LIMIT 1", (user["rider_id"],))


@app.get("/me/wallet")
def my_wallet(user=Depends(current_user)):
    with db() as cur:
        ledger = rows(cur, "SELECT ledger_id, tx_type, payment_channel, amount, balance_after, swap_id, created_at "
                           "FROM wallet_ledger WHERE rider_id=%s ORDER BY created_at DESC, ledger_id DESC LIMIT 100",
                      (user["rider_id"],))
    return {"wallet_balance": user["wallet_balance"], "ledger": ledger}


@app.post("/me/wallet/topup", status_code=201)
def topup(body: TopUp, user=Depends(current_user)):
    rid = user["rider_id"]
    with db() as cur:  # lock, update and ledger insert commit together
        row = one(cur, "SELECT wallet_balance, status FROM riders WHERE rider_id=%s FOR UPDATE", (rid,))
        if not row or row["status"] == "SUSPENDED":
            raise HTTPException(403, "Account suspended")
        balance = Decimal(row["wallet_balance"]) + body.amount
        cur.execute("UPDATE riders SET wallet_balance=%s WHERE rider_id=%s", (balance, rid))
        cur.execute("INSERT INTO wallet_ledger (rider_id, amount, tx_type, payment_channel, balance_after, created_at) "
                    "VALUES (%s,%s,'TOPUP',%s,%s,NOW())", (rid, body.amount, body.payment_channel, balance))
    return {"wallet_balance": balance}


@app.get("/me/swaps")
def my_swaps(user=Depends(current_user)):
    with db() as cur:
        return rows(cur, "SELECT w.swap_id, s.station_name station, w.returned_soc_pct, w.issued_soc_pct, "
                    "w.fee_charged, w.swap_status, w.swapped_at, "
                    "(SELECT d.status FROM swap_disputes d WHERE d.swap_id=w.swap_id AND d.rider_id=w.rider_id "
                    "ORDER BY d.dispute_id DESC LIMIT 1) dispute_status "
                    "FROM swaps w LEFT JOIN swap_stations s ON s.station_id=w.station_id "
                    "WHERE w.rider_id=%s ORDER BY w.swapped_at DESC LIMIT 100", (user["rider_id"],))


@app.get("/admin/revenue", dependencies=[Depends(admin)])
def revenue():
    with db() as cur:
        totals = {t: Decimal(0) for t in ("TOPUP", "PLAN_PURCHASE", "SWAP_FEE", "REFUND")}
        for r in rows(cur, "SELECT tx_type, SUM(ABS(amount)) total FROM wallet_ledger GROUP BY tx_type"):
            totals[r["tx_type"]] = r["total"]
        charged = one(cur, "SELECT COALESCE(SUM(fee_charged),0) v FROM swaps")["v"]
        bad = rows(cur, "SELECT w.swap_id, w.fee_charged, COALESCE(l.total,0) ledger_fee FROM swaps w "
                   "LEFT JOIN (SELECT swap_id, SUM(ABS(amount)) total FROM wallet_ledger "
                   "WHERE tx_type='SWAP_FEE' GROUP BY swap_id) l ON l.swap_id=w.swap_id "
                   "WHERE w.fee_charged<>COALESCE(l.total,0) ORDER BY w.swap_id DESC")
        held = one(cur, "SELECT COALESCE(SUM(wallet_balance),0) v FROM riders")["v"]
    diff = totals["SWAP_FEE"] - charged
    return {"totals": totals,
            "net_retained": totals["PLAN_PURCHASE"] + totals["SWAP_FEE"] - totals["REFUND"],
            "wallet_liability": held,
            "reconciliation": {"ledger_swap_fee": totals["SWAP_FEE"], "swaps_fee_charged": charged,
                               "difference": diff, "matched": diff == 0 and not bad,
                               "mismatch_count": len(bad), "mismatches": bad[:50]}}


@app.get("/admin/ledger-flow", dependencies=[Depends(admin)])
def ledger_flow(rider_id: int | None = None,
                tx_type: Literal["TOPUP", "PLAN_PURCHASE", "SWAP_FEE", "REFUND"] | None = None,
                payment_channel: Literal["CASH", "BKASH", "NAGAD", "SYSTEM"] | None = None,
                date_from: date | None = None, date_to: date | None = None,
                limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0)):
    where, args = ["1=1"], []
    for clause, value in (("rider_id=%s", rider_id), ("tx_type=%s", tx_type),
                          ("payment_channel=%s", payment_channel), ("created_at>=%s", date_from),
                          ("created_at<%s", date_to + timedelta(days=1) if date_to else None)):
        if value is not None:
            where.append(clause)
            args.append(value)
    cond = " AND ".join(where)
    with db() as cur:
        breakdown = rows(cur, "SELECT payment_channel, tx_type, COUNT(*) count, SUM(amount) total "
                         f"FROM wallet_ledger WHERE {cond} GROUP BY payment_channel, tx_type "
                         "ORDER BY payment_channel, tx_type", args)
        feed = rows(cur, "SELECT ledger_id, rider_id, tx_type, payment_channel, amount, balance_after, swap_id, created_at "
                    f"FROM wallet_ledger WHERE {cond} ORDER BY created_at DESC, ledger_id DESC LIMIT %s OFFSET %s",
                    args + [limit, offset])
    return {"breakdown": breakdown, "feed": feed}


@app.get("/admin/health", dependencies=[Depends(admin)])
def fleet_health():
    queue = ("SELECT w.swap_id, w.rider_id, s.station_name station, w.fee_charged, w.swap_status, w.swapped_at "
             "FROM swaps w LEFT JOIN swap_stations s ON s.station_id=w.station_id ")
    with db() as cur:
        return {
            "stations": rows(cur, "SELECT s.station_id, s.station_name, s.status, COUNT(w.swap_id) swaps, "
                             "COALESCE(SUM(w.fee_charged),0) fees FROM swap_stations s "
                             "LEFT JOIN swaps w ON w.station_id=s.station_id "
                             "GROUP BY s.station_id, s.station_name, s.status ORDER BY swaps DESC"),
            "failed": rows(cur, queue + "WHERE w.swap_status='FAILED' ORDER BY w.swapped_at DESC LIMIT 100"),
            # disputed swaps, plus any swap that has an open dispute record
            "disputed": rows(cur, "SELECT w.swap_id, w.rider_id, w.fee_charged, w.swap_status, d.reason, "
                             "d.status dispute_status, d.created_at FROM swaps w "
                             "LEFT JOIN swap_disputes d ON d.swap_id=w.swap_id "
                             "WHERE w.swap_status='DISPUTED' OR d.status='OPEN' "
                             "ORDER BY w.swapped_at DESC LIMIT 100"),
            "faulty_batteries": rows(cur, "SELECT battery_id, serial_no, soc_pct, status FROM batteries WHERE status='FAULTY'"),
            "locked_slots": rows(cur, "SELECT l.slot_id, s.station_name station, l.battery_id, l.slot_status FROM slots l "
                                 "JOIN swap_stations s ON s.station_id=l.station_id WHERE l.slot_status='LOCKED_FAULT'"),
        }
