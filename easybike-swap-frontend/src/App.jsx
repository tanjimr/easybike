import React, { useCallback, useEffect, useState } from "react";
import { Battery, Bike, LogOut, MapPin, Menu, RefreshCw, ShieldCheck, TrendingUp, Wallet, Activity, X } from "lucide-react";
import { api, token } from "./api.js";

const money = (n) => `৳${Number(n ?? 0).toLocaleString("en-BD")}`;
const when = (v) => (v ? new Date(v).toLocaleString("en-GB") : "—");
const TONE = { MAINTENANCE: "pending", DISPUTED: "pending", OPEN: "pending", LOCKED_FAULT: "faulty", REJECTED: "failed", RESOLVED: "success" };

const Status = ({ value }) => (
  <span className={`status status-${TONE[value] || String(value).toLowerCase().replaceAll("_", "-")}`}><i />{value}</span>
);

function useData(load, deps = []) {
  const [state, setState] = useState({ loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    load().then(
      (data) => live && setState({ data }),
      (e) => live && setState({ error: e.message })
    );
    return () => { live = false; };
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

function Load({ q, children }) {
  if (q.error) return <div className="panel"><p>{q.error}</p><button className="btn btn-outline" onClick={q.reload}>Try again</button></div>;
  if (q.data === undefined) return <div className="panel empty">Loading…</div>;
  return children(q.data);
}

// cols: [key, label, optional renderer]
function Table({ title, cols, rows, empty = "Nothing to show yet" }) {
  return (
    <div className="panel table-panel" style={{ marginBottom: 16 }}>
      <div className="panel-head"><h3>{title}</h3></div>
      <div className="table-wrap">
        <table>
          <thead><tr>{cols.map((c) => <th key={c[0]}>{c[1]}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>{cols.map(([k, , f]) => <td key={k}>{f ? f(r[k], r) : r[k] ?? "—"}</td>)}</tr>
            ))}
            {!rows.length && <tr><td colSpan={cols.length} className="empty">{empty}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const Stats = ({ items }) => (
  <div className="stats-grid">
    {items.map(([label, value]) => (
      <div className="stat-card" key={label}><div className="stat-top">{label}</div><div className="stat-value">{value}</div></div>
    ))}
  </div>
);

const Field = ({ label, value, onChange, options, ...props }) => (
  <label className="field-label">
    {label}
    {options ? (
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o} value={o}>{o || "All"}</option>)}
      </select>
    ) : <input value={value} onChange={(e) => onChange(e.target.value)} {...props} />}
  </label>
);

/* Rider */
function Stations() {
  const [area, setArea] = useState("");
  const [status, setStatus] = useState("");
  const q = useData(() => api.stations({ area, status }), [area, status]);
  return (
    <>
      <div className="form-grid">
        <Field label="Area" value={area} onChange={setArea} placeholder="e.g. Mirpur" />
        <Field label="Status" value={status} onChange={setStatus} options={["", "ONLINE", "MAINTENANCE", "OFFLINE"]} />
      </div>
      <Load q={q}>{(d) => <Table title="Swap stations" rows={d} cols={[["name", "Station"], ["area", "Area"],
        ["status", "Status", (v) => <Status value={v} />], ["ready_slots", "Ready"], ["charging_slots", "Charging"], ["total_slots", "Slots"]]} />}</Load>
    </>
  );
}

function Plans() {
  return <Load q={useData(api.plans)}>{(d) => <Table title="Plans" rows={d} cols={[["name", "Plan"], ["price", "Price", money],
    ["swap_limit", "Swaps"], ["validity_days", "Days"], ["extra_swap_fee", "Extra swap fee", money]]} />}</Load>;
}

function MyBattery() {
  return <Load q={useData(api.battery)}>{(b) => b ? <Stats items={[["Serial number", b.serial_no], ["Charge", `${b.soc_pct}%`],
    ["Capacity", `${b.capacity_kwh} kWh`], [b.chemistry, <Status value={b.status} />]]} />
    : <div className="panel">No battery is assigned to you. Visit an online station to get one.</div>}</Load>;
}

const LowBalance = ({ balance, go }) => Number(balance) < 100 && (
  <div className="panel" style={{ marginBottom: 16 }}>
    <p>Your balance is low ({money(balance)}). Top up before your next swap.</p>
    {go && <button className="btn btn-primary" onClick={go}>Top up wallet</button>}
  </div>
);

function MyWallet() {
  const q = useData(api.wallet);
  const [amount, setAmount] = useState("");
  const [channel, setChannel] = useState("BKASH");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.topup({ amount, payment_channel: channel });
      setAmount(""); setMessage("Top-up added."); q.reload();
    } catch (err) { setMessage(err.message); }
    setBusy(false);
  }
  return (
    <Load q={q}>{(d) => (
      <>
        <Stats items={[["Wallet balance", money(d.wallet_balance)]]} />
        <LowBalance balance={d.wallet_balance} />
        <form className="panel" style={{ marginBottom: 16 }} onSubmit={submit}>
          <div className="form-grid">
            <Field label="Amount (৳)" value={amount} onChange={setAmount} type="number" min="1" max="50000" step="0.01" required />
            <Field label="Paid with" value={channel} onChange={setChannel} options={["BKASH", "NAGAD", "CASH"]} />
          </div>
          <button className="btn btn-primary" disabled={busy}>Top up wallet</button> {message}
        </form>
        <Table title="Wallet history" rows={d.ledger} cols={[["created_at", "Date", when], ["tx_type", "Type"],
          ["payment_channel", "Channel"], ["amount", "Amount", money], ["balance_after", "Balance after", money]]} />
      </>
    )}</Load>
  );
}

function MySwaps({ go }) {
  const q = useData(() => Promise.all([api.swaps(), api.me()]));
  return <Load q={q}>{([swaps, me]) => (
    <>
      <LowBalance balance={me.wallet_balance} go={go} />
      <Table title="Swap receipts" rows={swaps} cols={[["swapped_at", "Date", when], ["station", "Station"],
        ["returned_soc_pct", "Returned %"], ["issued_soc_pct", "Issued %"], ["fee_charged", "Fee", money],
        ["swap_status", "Status", (v) => <Status value={v} />], ["dispute_status", "Dispute", (v) => v ? <Status value={v} /> : "—"]]} />
    </>
  )}</Load>;
}

/* Admin (read-only) */
function Revenue() {
  return <Load q={useData(api.revenue)}>{({ totals: t, reconciliation: r, ...d }) => (
    <>
      <Stats items={[["Top-ups", money(t.TOPUP)], ["Plan purchases", money(t.PLAN_PURCHASE)], ["Swap fees", money(t.SWAP_FEE)],
        ["Refunds", money(t.REFUND)], ["Net retained", money(d.net_retained)], ["Held in rider wallets", money(d.wallet_liability)]]} />
      <div className="panel" style={{ marginBottom: 16 }}>
        <Status value={r.matched ? "COMPLETED" : "FAILED"} /> Ledger swap fees {money(r.ledger_swap_fee)}, swap records {money(r.swaps_fee_charged)},
        difference {money(r.difference)}, mismatched swaps: {r.mismatch_count}
      </div>
      <Table title="Swaps that don’t match the ledger" rows={r.mismatches} empty="All swap fees match"
        cols={[["swap_id", "Swap"], ["fee_charged", "Swap fee", money], ["ledger_fee", "In ledger", money]]} />
    </>
  )}</Load>;
}

function MoneyFlow() {
  const [f, setF] = useState({ rider_id: "", tx_type: "", payment_channel: "", date_from: "", date_to: "" });
  const [page, setPage] = useState(0);
  const set = (k) => (v) => { setF({ ...f, [k]: v }); setPage(0); };
  const q = useData(() => api.ledgerFlow({ ...f, offset: page * 100 }), [...Object.values(f), page]);
  return (
    <>
      <div className="form-grid">
        <Field label="Rider ID" value={f.rider_id} onChange={set("rider_id")} type="number" min="1" />
        <Field label="Type" value={f.tx_type} onChange={set("tx_type")} options={["", "TOPUP", "PLAN_PURCHASE", "SWAP_FEE", "REFUND"]} />
        <Field label="Channel" value={f.payment_channel} onChange={set("payment_channel")} options={["", "CASH", "BKASH", "NAGAD", "SYSTEM"]} />
        <Field label="From" value={f.date_from} onChange={set("date_from")} type="date" />
        <Field label="To" value={f.date_to} onChange={set("date_to")} type="date" />
      </div>
      <Load q={q}>{(d) => (
        <>
          <Table title="By channel and type" rows={d.breakdown} cols={[["payment_channel", "Channel"], ["tx_type", "Type"], ["count", "Entries"], ["total", "Total", money]]} />
          <Table title="Ledger feed" rows={d.feed} cols={[["created_at", "Date", when], ["rider_id", "Rider"], ["tx_type", "Type"], ["payment_channel", "Channel"],
            ["amount", "Amount", money], ["balance_after", "Balance after", money], ["swap_id", "Swap"]]} />
          <button className="btn btn-outline" disabled={!page} onClick={() => setPage(page - 1)}>Newer</button>{" "}
          <button className="btn btn-outline" disabled={d.feed.length < 100} onClick={() => setPage(page + 1)}>Older</button>
        </>
      )}</Load>
    </>
  );
}

function FleetHealth() {
  const swapCols = [["swap_id", "Swap"], ["rider_id", "Rider"], ["fee_charged", "Fee", money], ["swap_status", "Status", (v) => <Status value={v} />]];
  return <Load q={useData(api.health)}>{(d) => (
    <>
      <Table title="Stations" rows={d.stations} cols={[["name", "Station"], ["status", "Status", (v) => <Status value={v} />], ["swaps", "Swaps"], ["fees", "Fees", money]]} />
      <Table title="Failed swaps" rows={d.failed} cols={[...swapCols, ["station", "Station"], ["swapped_at", "Date", when]]} />
      <Table title="Disputed swaps" rows={d.disputed} cols={[...swapCols, ["reason", "Reason"], ["dispute_status", "Dispute"]]} />
      <Table title="Faulty batteries" rows={d.faulty_batteries} cols={[["serial_no", "Serial"], ["soc_pct", "Charge %"], ["status", "Status", (v) => <Status value={v} />]]} />
      <Table title="Locked slots" rows={d.locked_slots} cols={[["slot_id", "Slot"], ["station", "Station"], ["battery_id", "Battery"], ["status", "Status", (v) => <Status value={v} />]]} />
    </>
  )}</Load>;
}

/* Shell and auth */
const VIEWS = {
  RIDER: [["Stations", MapPin, Stations], ["Plans", ShieldCheck, Plans], ["My battery", Battery, MyBattery], ["Wallet", Wallet, MyWallet], ["Swap history", RefreshCw, MySwaps]],
  ADMIN: [["Revenue", TrendingUp, Revenue], ["Money flow", Wallet, MoneyFlow], ["Station and fleet health", Activity, FleetHealth]],
};

function Shell({ user, signOut }) {
  const views = VIEWS[user.role] || VIEWS.RIDER;
  const [active, setActive] = useState(views[0][0]);
  const [open, setOpen] = useState(false);
  const Page = views.find((v) => v[0] === active)[2];
  return (
    <div className="app-shell">
      <aside className={`sidebar ${open ? "sidebar-open" : ""}`}>
        <div className="brand"><div className="brand-mark"><Bike size={25} /></div><div><b>EasyBike</b><strong>Swap</strong></div>
          <button className="mobile-close" aria-label="Close menu" onClick={() => setOpen(false)}><X /></button></div>
        <nav>
          {views.map(([label, Icon]) => (
            <button key={label} className={`nav-item ${active === label ? "active" : ""}`} onClick={() => { setActive(label); setOpen(false); }}>
              <Icon size={18} /><span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom"><button className="nav-item" onClick={signOut}><LogOut size={18} /><span>Sign out</span></button></div>
      </aside>
      {open && <div className="sidebar-scrim" onClick={() => setOpen(false)} />}
      <main className="main-content">
        <header className="topbar">
          <button className="mobile-menu" aria-label="Open menu" onClick={() => setOpen(true)}><Menu /></button>
          <b>{active}</b><span>{user.full_name}</span>
        </header>
        <div className="page-content"><Page go={() => setActive("Wallet")} /></div>
      </main>
    </div>
  );
}

function Auth({ onAuth, notice }) {
  const [register, setRegister] = useState(false);
  const [f, setF] = useState({ full_name: "", phone: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF({ ...f, [k]: v });
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const d = await (register ? api.register(f) : api.login({ phone: f.phone, password: f.password }));
      token.set(d.access_token);
      onAuth(d.user);
    } catch (err) { setError(err.message); }
    setBusy(false);
  }
  const message = error || notice;
  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 16 }}>
      <form className="modal" onSubmit={submit}>
        <div className="modal-head"><h3>EasyBike Swap</h3></div>
        {register && <Field label="Full name" value={f.full_name} onChange={set("full_name")} required minLength={2} />}
        <Field label="Phone number" value={f.phone} onChange={set("phone")} type="tel" required />
        <Field label="Password" value={f.password} onChange={set("password")} type="password" required minLength={register ? 8 : 1} />
        {message && <p role="alert">{message}</p>}
        {message === "Account suspended" && <a href="mailto:support@easybikeswap.com">Contact support to restore your account</a>}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={() => { setRegister(!register); setError(""); }}>
            {register ? "I have an account" : "Create account"}
          </button>
          <button className="btn btn-primary" disabled={busy}>{register ? "Create account" : "Sign in"}</button>
        </div>
      </form>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(Boolean(token.get()));
  const signOut = useCallback((message = "") => { token.clear(); setUser(null); setNotice(message); }, []);
  useEffect(() => {
    const onError = (e) => signOut(e.detail);
    window.addEventListener("auth-error", onError);
    if (token.get()) api.me().then(setUser, (e) => setNotice(e.message)).finally(() => setChecking(false));
    return () => window.removeEventListener("auth-error", onError);
  }, [signOut]);
  if (checking) return <div className="empty">Loading…</div>;
  return user ? <Shell user={user} signOut={() => signOut()} /> : <Auth notice={notice} onAuth={(u) => { setNotice(""); setUser(u); }} />;
}
