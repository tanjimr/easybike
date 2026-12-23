const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
const KEY = "easybike_token";

export const token = {
  get: () => sessionStorage.getItem(KEY),
  set: (v) => sessionStorage.setItem(KEY, v),
  clear: () => sessionStorage.removeItem(KEY),
};

export async function apiRequest(path, options = {}) {
  if (!API_BASE) throw new Error("VITE_API_BASE_URL is not set.");
  const auth = token.get() ? { Authorization: `Bearer ${token.get()}` } : {};
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...auth, ...options.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = body?.detail;
    const error = new Error(
      Array.isArray(detail) ? detail.map((d) => `${d.loc.at(-1)}: ${d.msg}`).join(", ")
        : detail || `Request failed (${response.status})`
    );
    error.status = response.status;
    if (response.status === 401 || detail === "Account suspended") {
      window.dispatchEvent(new CustomEvent("auth-error", { detail: error.message }));
    }
    throw error;
  }
  return body;
}

const post = (path, data) => apiRequest(path, { method: "POST", body: JSON.stringify(data) });
const query = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();

export const api = {
  login: (d) => post("/auth/login", d),
  register: (d) => post("/auth/register", d),
  me: () => apiRequest("/me"),
  stations: (f = {}) => apiRequest(`/stations?${query(f)}`),
  plans: () => apiRequest("/plans"),
  battery: () => apiRequest("/me/battery"),
  wallet: () => apiRequest("/me/wallet"),
  topup: (d) => post("/me/wallet/topup", d),
  swaps: () => apiRequest("/me/swaps"),
  revenue: () => apiRequest("/admin/revenue"),
  ledgerFlow: (f = {}) => apiRequest(`/admin/ledger-flow?${query(f)}`),
  health: () => apiRequest("/admin/health"),
};
