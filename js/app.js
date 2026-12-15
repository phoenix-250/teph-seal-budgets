// =====================================================================
// Teph Seal Budgets — the whole app (plain JavaScript, no build step).
// Sections, in order:
//   1. Setup & helpers        5. Sheets (pop-up panels)
//   2. App state              6. Saving data (Supabase calls)
//   3. Budget math            7. Shell: tabs, render, clicks
//   4. Screens (views)        8. Login & startup
// =====================================================================
(function () {
"use strict";

/* ---------- 1. Setup & helpers ---------- */
const CFG = window.APP_CONFIG || {};
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => (n < 0 ? "−" : "") + "$" + Math.abs(Math.round(n)).toLocaleString("en-US");
const money2 = (n) => (n < 0 ? "−" : "") + "$" + Math.abs(Number(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pad = (n) => String(n).padStart(2, "0");
const num = (v) => { const n = parseFloat(String(v ?? "").replace(/[$,\s]/g, "")); return isFinite(n) ? n : 0; };
const today = new Date();
const todayISO = today.getFullYear() + "-" + pad(today.getMonth() + 1) + "-" + pad(today.getDate());
const ls = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };
const WATCH_AT = CFG.WATCH_AT || 0.9;
const ROLE = { manager: "Area Manager", district: "District (sees all)", admin: "Admin" };
// Pay screen quick buttons — edit these lists to change the big buttons.
const QUICK_HOURS = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5];
const QUICK_DOLLARS = [10, 20, 25, 50, 75, 100, 150, 200];
const PAY_REASONS = ["Extra job", "Redo / comeback", "Coverage", "Rush job", "Bonus", "Other"];
const round2 = (n) => Math.round(n * 100) / 100;

document.title = CFG.APP_NAME || document.title;
$("#appName").textContent = CFG.APP_NAME || "Budgets";

if (!window.supabase || !CFG.SUPABASE_URL || CFG.SUPABASE_URL.includes("YOUR-")) {
  $("#view").innerHTML = `<div class="card setup"><h2>Almost there</h2><p class="hint">Add your Supabase Project URL and publishable key to <b>js/config.js</b>, then reload. See SETUP.md, step 5.</p></div>`;
  $("#who").textContent = "Not connected";
  return;
}
const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);

/* ---------- 2. App state ---------- */
const S = {
  mode: "loading",          // loading | login | locked | admin | district | manager
  me: null,                 // my profile row
  cats: [], stores: [], people: {}, spend: [], employees: [], mkt: {}, mktErr: "",
  pay: { storeId: null, catId: null, empId: null, mode: "hours", qty: "", reason: "Extra job", note: "", date: todayISO, other: { first: "", init: "", rate: "" } },
  tab: null,
  month: new Date(today.getFullYear(), today.getMonth(), 1),
  sheet: null, loadedFor: null,
  payView: "log", queue: [], entered: [], queueErr: "",   // admin payroll list
};

/* ---------- 3. Budget math ---------- */
const activeCats = () => S.cats.filter((c) => !c.archived);
const catName = (id) => (S.cats.find((c) => c.id === id) || { name: "Removed category" }).name;
const monthStart = (d = S.month) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-01";
const nextMonthStart = () => monthStart(new Date(S.month.getFullYear(), S.month.getMonth() + 1, 1));
const monthLabel = () => S.month.toLocaleDateString("en-US", { month: "long", year: "numeric" });
const isAdmin = () => S.mode === "admin";
const seesAll = () => S.mode === "admin" || S.mode === "district";
const visibleStores = () => (seesAll() ? S.stores : S.stores.filter((s) => s.manager_id === S.me.id));
const nameOf = (uid) => !uid ? "Unassigned" : uid === S.me?.id ? "You" : (S.people[uid]?.full_name || S.people[uid]?.email || "Former team member");
const storeName = (id) => (S.stores.find((s) => s.id === id) || { name: "Removed store" }).name;
const payCats = () => activeCats().filter((c) => c.pays_people);
const purchaseCats = () => activeCats().filter((c) => !c.pays_people);
const empName = (e) => `${e.first_name} ${e.last_initial}.`;
const canEditEmps = (storeId) => isAdmin() || (S.mode === "manager" && S.stores.some((s) => s.id === storeId && s.manager_id === S.me.id));

// One monthly budget per category for the whole market (categories.monthly_budget, migration 003).
const catBudget = (c) => num(c && c.monthly_budget);
// Market-wide spend per category this month (from the market_spent database function).
const mktSpent = (catId) => num(S.mkt[catId]);
const SHARE_FLAG = 1.25;   // flag a store that has used 25%+ more than its fair share (budget ÷ number of stores)
function spentOf(storeIds, catIds) {
  const ids = catIds || activeCats().map((c) => c.id), set = new Set(storeIds);
  return S.spend.reduce((a, e) => a + (set.has(e.store_id) && ids.includes(e.category_id) ? num(e.amount) : 0), 0);
}
function pace() {
  const y = S.month.getFullYear(), m = S.month.getMonth(), days = new Date(y, m + 1, 0).getDate();
  if (y === today.getFullYear() && m === today.getMonth()) return { pct: today.getDate() / days, day: today.getDate(), days, now: true };
  return S.month < new Date(today.getFullYear(), today.getMonth(), 1) ? { pct: 1, day: days, days } : { pct: 0, day: 0, days };
}
function status(spent, budget, p) {
  if (budget <= 0) return spent > 0 ? "bad" : "good";
  const r = spent / budget;
  if (r > 1) return "bad";
  if (r > WATCH_AT || (p > 0 && r - p > 0.12)) return "warn";
  return "good";
}
const STXT = { good: "On pace", warn: "Watch", bad: "Over" };
function bar(spent, budget, p, cls) {
  const w = budget > 0 ? Math.min(100, (spent / budget) * 100) : spent ? 100 : 0;
  return `<div class="bar" role="img" aria-label="${money(spent)} of ${money(budget)} used"><i class="${cls}" style="width:${w}%"></i>${p > 0 && p < 1 ? `<span class="pace" style="left:calc(${p * 100}% - 1px)"></span>` : ""}</div>`;
}
/* ---------- 4. Screens ---------- */
function heroBlock() {
  const p = pace(), cats = activeCats();
  const budget = cats.reduce((a, c) => a + catBudget(c), 0), spent = cats.reduce((a, c) => a + mktSpent(c.id), 0), st = status(spent, budget, p.pct);
  const proj = p.now && p.pct > 0.06 ? spent / p.pct : null;
  const paceTxt = p.pct === 0 ? "Month hasn't started" : p.pct === 1 ? "Month closed" : `Day ${p.day} of ${p.days}`;
  const right = proj ? `On track for ${money(proj)}${budget > 0 && proj > budget ? " (over)" : ""}` : `${budget > 0 ? Math.round((spent / budget) * 100) : 0}% used`;
  return `<section class="hero" aria-label="Totals">
    <div class="label">${esc(CFG.MARKET || "Market")} · left to spend</div>
    <div><div class="hero-big num">${money(budget - spent)}</div><div class="hero-sub">${money(spent)} spent of ${money(budget)}</div></div>
    ${bar(spent, budget, p.pct, st)}
    <div class="legend"><span>${paceTxt}</span><span>${right}</span></div></section>`;
}
function catCards() {
  const p = pace();
  return `<section class="cats" aria-label="By category">${activeCats().map((c) => {
    const b = catBudget(c), sp = mktSpent(c.id), k = status(sp, b, p.pct);
    return `<button class="cat" data-catsheet="${esc(c.id)}"><div class="cat-top"><span class="label">${esc(c.name)}</span>${k !== "good" ? `<span class="pill ${k}">${STXT[k]}</span>` : ""}</div><div class="cat-amt num ${sp > b ? "bad" : ""}">${money(b - sp)}</div><div class="cat-of num">left of ${money(b)}</div>${bar(sp, b, p.pct, k)}</button>`;
  }).join("")}</section>`;
}
// Stores that have used noticeably more than their fair share (budget ÷ number of stores). Admin/district only.
function aboveShare() {
  if (!seesAll() || !S.stores.length) return [];
  const n = S.stores.length, out = [];
  activeCats().forEach((c) => {
    const share = catBudget(c) / n; if (!(share > 0)) return;
    S.stores.forEach((s) => { const sp = spentOf([s.id], [c.id]); if (sp > share * SHARE_FLAG) out.push({ s, c, sp, share }); });
  });
  return out.sort((a, b) => b.sp / b.share - a.sp / a.share);
}
function shareBlock() {
  const hot = aboveShare(); if (!hot.length) return "";
  return `<section class="sec"><div class="sec-head"><h2>Above their share</h2><span class="hint">Share = budget ÷ ${S.stores.length} stores</span></div>
    <div class="list">${hot.slice(0, 5).map((x) => `<button class="row" data-catsheet="${esc(x.c.id)}"><div style="min-width:0"><div class="row-name">${esc(x.s.name)}</div><div class="row-meta num">${esc(x.c.name)} · share ${money(x.share)}</div></div><div class="row-amt num">${money(x.sp)}</div></button>`).join("")}</div></section>`;
}
function recentBlock() {
  const items = [...S.spend].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 5);
  return `<section class="sec"><div class="sec-head"><h2>${seesAll() ? "Latest activity" : "Your stores' activity"}</h2><button class="link" data-act="csv">Export ${esc(S.month.toLocaleDateString("en-US", { month: "short" }))} CSV</button></div>
  <div class="list">${items.length ? items.map((e) => txRow(e, false)).join("") : `<div class="empty">Nothing logged for ${monthLabel()} yet.</div>`}</div></section>`;
}
function txRow(e, inStore) {
  const d = e.spent_on ? new Date(e.spent_on + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
  const canDel = isAdmin() || (e.created_by === S.me.id && !e.processed);
  const title = e.employee_name ? `${esc(e.employee_name)} · ${esc(e.item || "Pay")}` : esc(e.item || "Purchase");
  const hrs = e.hours ? `<span>${esc(+e.hours)} hrs × ${money2(num(e.rate))}</span>·` : "";
  return `<div class="tx"><div class="tx-item">${title}</div><div class="tx-amt num">${money2(num(e.amount))}</div>
    <div class="tx-meta"><span>${esc(catName(e.category_id))}</span>·${hrs}${inStore ? "" : `<span>${esc(storeName(e.store_id))}</span>·`}<span>${esc(d)}</span>${e.vendor ? `·<span>${esc(e.vendor)}</span>` : ""}${e.processed ? `<span class="pill good">In payroll</span>` : ""}</div>
    ${canDel ? `<button class="link" data-del="spend" data-id="${esc(e.id)}">Remove</button>` : ""}</div>`;
}
function vHome() {
  if (!activeCats().length) return `<div class="card"><h2>No categories yet</h2><p class="hint">${isAdmin() ? "Add categories and their monthly budgets in Settings." : "Your admin hasn't set up budgets yet."}</p>${isAdmin() ? `<button class="btn" data-tab="settings">Open Settings</button>` : ""}</div>`;
  const needsDb = S.mktErr && isAdmin() ? `<div class="card"><h3>Database update needed</h3><p class="hint" style="margin:0">Run migration 003 in Supabase (SQL Editor) to turn on market-wide budgets.</p></div>` : "";
  const noBudget = isAdmin() && !S.mktErr && activeCats().every((c) => !(catBudget(c) > 0)) ? `<div class="card"><p class="hint" style="margin:0">Set each category's monthly budget in Settings.</p><button class="btn sm" data-tab="settings">Open Settings</button></div>` : "";
  return `${needsDb}${heroBlock()}${noBudget}${catCards()}${shareBlock()}${recentBlock()}`;
}
function vLog() {
  if (!S.stores.length) return `<div class="card"><h2>Log a purchase</h2><p class="hint">No stores have been set up yet.</p></div>`;
  if (!purchaseCats().length) return `<div class="card"><h2>Log a purchase</h2><p class="hint">No purchase categories yet. Employee pay is logged on the Pay tab.</p></div>`;
  const last = ls.get("tsb-store"), lastCat = ls.get("tsb-cat");
  const mine = new Set(visibleStores().map((s) => s.id));
  const opt = (s) => `<option value="${esc(s.id)}" ${s.id === last ? "selected" : ""}>${esc(s.name)}</option>`;
  const yours = S.stores.filter((s) => mine.has(s.id)), others = S.stores.filter((s) => !mine.has(s.id));
  const catOk = purchaseCats().some((c) => c.id === lastCat);
  return `<form class="card" id="logForm" novalidate>
    <h2>Log a purchase</h2>
    <div class="field"><label for="f-store">Store</label><select id="f-store">
      ${yours.length && !seesAll() ? `<optgroup label="Your stores">${yours.map(opt).join("")}</optgroup><optgroup label="Other stores">${others.map(opt).join("")}</optgroup>` : S.stores.map(opt).join("")}
    </select></div>
    <div class="field"><span class="flabel">Category</span><div class="seg">${purchaseCats().map((c, i) => `<input type="radio" name="cat" id="c-${esc(c.id)}" value="${esc(c.id)}" ${(catOk ? c.id === lastCat : i === 0) ? "checked" : ""}><label for="c-${esc(c.id)}">${esc(c.name)}</label>`).join("")}</div></div>
    <div class="field"><label for="f-item">What it was for</label><input id="f-item" maxlength="120" placeholder="e.g. Microfiber towels, 300 ct"></div>
    <div class="grid2">
      <div class="field"><label for="f-amt">Amount ($)</label><input id="f-amt" inputmode="decimal" placeholder="0.00"></div>
      <div class="field"><label for="f-date">Date</label><input id="f-date" type="date" value="${todayISO}"></div>
    </div>
    <div class="field"><label for="f-vendor">Vendor or note <span class="hint">(optional)</span></label><input id="f-vendor" maxlength="80"></div>
    <button class="btn" type="submit" id="f-save">Save purchase</button>
    <div class="msg" id="f-msg" role="status"></div>
  </form>`;
}
function vSettings() {
  const cats = activeCats(), total = cats.reduce((a, c) => a + catBudget(c), 0), archived = S.cats.filter((c) => c.archived);
  const people = Object.keys(S.people).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  return `<section class="sec"><div class="sec-head"><h2>Monthly budgets</h2><button class="btn sm" data-act="edit-cat" data-id="new">Add category</button></div>
    <div class="list">${cats.map((c) => `<button class="row" data-act="edit-cat" data-id="${esc(c.id)}"><div style="min-width:0"><div class="row-name">${esc(c.name)}</div><div class="row-meta">${c.pays_people ? "Employee pay · Pay tab" : "Purchases tab"}</div></div><div class="row-amt num">${money(catBudget(c))}</div></button>`).join("") || `<div class="empty">No categories yet.</div>`}
      ${cats.length ? `<div class="group-head"><b>Whole market</b><span class="num">${money(total)} / month</span></div>` : ""}</div>
    ${archived.length ? `<div class="hint">Removed: ${archived.map((c) => `${esc(c.name)} <button class="link" data-act="restore-cat" data-id="${esc(c.id)}">restore</button>`).join(" · ")}</div>` : ""}
  </section>
  <section class="sec"><div class="sec-head"><h2>Stores</h2><button class="btn sm" data-act="edit-store" data-id="new">Add store</button></div>
    <div class="list">${S.stores.length ? [...S.stores].sort((a, b) => a.name.localeCompare(b.name)).map((s) => `<button class="row" data-act="edit-store" data-id="${esc(s.id)}"><div style="min-width:0"><div class="row-name">${esc(s.name)}</div><div class="row-meta">${esc(nameOf(s.manager_id))}</div></div></button>`).join("") : `<div class="empty">No stores yet.</div>`}</div>
  </section>
  <section class="sec"><div class="sec-head"><h2>Team</h2><button class="btn sm" data-act="add-person">Add person</button></div>
    <div class="list">${people.map((uid) => { const p = S.people[uid], n = S.stores.filter((s) => s.manager_id === uid).length;
      return `<button class="row" data-act="edit-person" data-id="${esc(uid)}"><div style="min-width:0"><div class="row-name">${esc(p.full_name || p.email)}${uid === S.me.id ? " (you)" : ""}</div><div class="row-meta">${esc(ROLE[p.role] || p.role)} · ${n} store${n === 1 ? "" : "s"}</div></div>${p.active ? "" : `<span class="pill bad">Locked</span>`}</button>`; }).join("")}</div>
    <p class="hint" style="margin:0">Add a person with their email and a temporary password, then text it to them. Locking someone signs them out right away.</p>
  </section>`;
}

/* ---------- 4b. Pay screen (Extra Pay / SPIFF, big buttons, hours → dollars) ---------- */
function payPool() { return seesAll() ? S.stores : visibleStores(); }
function payCalc() {
  const P = S.pay, own = payPool().some((s) => s.id === P.storeId);
  const emp = own ? S.employees.find((e) => e.id === P.empId && e.active) : null;
  const name = own ? (emp ? empName(emp) : "") : (P.other.first.trim() && /^[A-Za-z]$/.test(P.other.init.trim()) ? `${P.other.first.trim()} ${P.other.init.trim().toUpperCase()}.` : "");
  const rate = round2(own ? num(emp && emp.rate) : num(P.other.rate));
  const q = round2(num(P.qty));
  const amt = P.mode === "hours" ? round2(q * rate) : q;
  let why = "";
  if (!name) why = own ? "Pick who it's for" : "Enter first name and last initial";
  else if (!(q > 0)) why = P.mode === "hours" ? "Enter hours" : "Enter an amount";
  else if (P.mode === "hours" && !(rate > 0)) why = "Set their rate first";
  return { own, emp, name, rate, q, amt, ok: !why, why };
}
function vPay() {
  const cats = payCats(), P = S.pay, pool = payPool();
  if (!S.stores.length) return `<div class="card"><h2>Pay</h2><p class="hint">No stores have been set up yet.</p></div>`;
  if (!cats.length) return `<div class="card"><h2>Pay</h2><p class="hint">No pay categories. ${isAdmin() ? "In Stores → Categories, set Extra Pay to “Paid to employees”." : "Ask your admin to set one up."}</p></div>`;
  const viewTog = isAdmin() ? `<div class="toggle2" role="group" aria-label="Pay view"><button type="button" data-pay="view" data-v="log" aria-pressed="${S.payView === "log"}">Log pay</button><button type="button" data-pay="view" data-v="queue" aria-pressed="${S.payView === "queue"}">To enter${S.queue.length ? " · " + S.queue.length : ""}</button></div>` : "";
  if (isAdmin() && S.payView === "queue") return `<div class="pay">${viewTog}${vQueue()}</div>`;
  if (!S.stores.some((s) => s.id === P.storeId)) { const last = ls.get("tsb-pay-store"); P.storeId = (pool.find((s) => s.id === last) || pool[0] || S.stores[0]).id; }
  if (!cats.some((c) => c.id === P.catId)) P.catId = cats[0].id;
  const c = payCalc(), others = S.stores.filter((s) => !pool.some((x) => x.id === s.id));
  const emps = S.employees.filter((e) => e.store_id === P.storeId && e.active).sort((a, b) => a.first_name.localeCompare(b.first_name));
  const quick = P.mode === "hours" ? QUICK_HOURS : QUICK_DOLLARS;
  const recent = S.spend.filter((e) => e.store_id === P.storeId && cats.some((k) => k.id === e.category_id))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 8);
  const pb = cats.length > 1 ? `<div class="toggle2" role="group" aria-label="Type">${cats.slice(0, 2).map((k) => `<button type="button" data-pay="cat" data-v="${esc(k.id)}" aria-pressed="${k.id === P.catId}">${esc(k.name)}</button>`).join("")}</div>${cats.length > 2 ? `<div class="chipsw" style="margin-top:8px">${cats.slice(2).map((k) => `<button class="chip lg" data-pay="cat" data-v="${esc(k.id)}" aria-pressed="${k.id === P.catId}">${esc(k.name)}</button>`).join("")}</div>` : ""}` : "";
  return `<div class="pay">
    ${viewTog}${pb}
    <section><div class="step-label"><b>Store</b></div>
      <div class="chipsw">${pool.map((s) => `<button class="chip lg" data-pay="store" data-v="${esc(s.id)}" aria-pressed="${s.id === P.storeId}">${esc(s.name)}</button>`).join("")}</div>
      ${others.length ? `<select id="pay-other-store" style="margin-top:8px;width:100%;min-height:46px;padding:8px 12px;border:1px solid var(--line);border-radius:12px;background:var(--surface)"><option value="">${pool.length ? "Another store…" : "Pick a store…"}</option>${others.map((s) => `<option value="${esc(s.id)}" ${s.id === P.storeId ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>` : ""}
    </section>
    <section><div class="step-label"><b>Who</b>${c.own && canEditEmps(P.storeId) ? `<button class="link" data-act="emps" data-id="${esc(P.storeId)}">Manage employees</button>` : ""}</div>
      ${c.own ? `<div class="tiles">${emps.map((e) => `<button class="tile" data-pay="emp" data-v="${esc(e.id)}" aria-pressed="${e.id === P.empId}"><b>${esc(empName(e))}</b><span>${num(e.rate) > 0 ? money2(e.rate) + "/hr" : "No rate set"}</span></button>`).join("")}
        ${canEditEmps(P.storeId) ? `<button class="tile add" data-act="emp-add">+ Add employee</button>` : ""}</div>
        ${!emps.length && !canEditEmps(P.storeId) ? `<p class="hint">No employees listed for this store yet.</p>` : ""}`
      : `<div class="other-emp"><div class="field"><label for="o-first">First name</label><input id="o-first" maxlength="30" value="${esc(P.other.first)}" autocomplete="off"></div>
         <div class="field"><label for="o-init">Last initial</label><input id="o-init" maxlength="1" value="${esc(P.other.init)}" autocomplete="off" style="text-transform:uppercase;text-align:center"></div></div>
         <p class="hint" style="margin:6px 0 0">This isn't your store, so its employee list is hidden. Type the name instead.</p>`}
    </section>
    <section><div class="step-label"><b>How much</b></div>
      <div class="toggle2" role="group" aria-label="Enter in"><button type="button" data-pay="mode" data-v="hours" aria-pressed="${P.mode === "hours"}">Hours</button><button type="button" data-pay="mode" data-v="dollars" aria-pressed="${P.mode === "dollars"}">Dollars</button></div>
      <div class="qgrid" style="margin-top:10px">${quick.map((v) => `<button class="qbtn" data-pay="q" data-v="${v}" aria-pressed="${num(P.qty) === v}">${P.mode === "hours" ? v : "$" + v}</button>`).join("")}</div>
      <div class="amount"><button class="stepbtn" type="button" data-pay="step" data-v="-1" aria-label="Less">−</button>
        <input id="pay-qty" inputmode="decimal" value="${esc(P.qty)}" placeholder="${P.mode === "hours" ? "0 hrs" : "$0"}" aria-label="${P.mode === "hours" ? "Hours" : "Dollars"}" autocomplete="off">
        <button class="stepbtn" type="button" data-pay="step" data-v="1" aria-label="More">+</button></div>
      ${P.mode === "hours" ? (c.own
        ? (c.emp ? `<div class="rate-line ${c.rate > 0 ? "" : "warn"}"><span>${esc(empName(c.emp))}'s rate: <b class="num">${c.rate > 0 ? money2(c.rate) + "/hr" : "not set"}</b></span>${canEditEmps(P.storeId) ? `<button class="btn ghost sm" data-act="emp-edit" data-id="${esc(c.emp.id)}">${c.rate > 0 ? "Change" : "Set rate"}</button>` : ""}</div>` : "")
        : `<div class="field" style="margin-top:10px"><label for="o-rate">Their rate ($ per hour)</label><input id="o-rate" inputmode="decimal" value="${esc(P.other.rate)}" placeholder="0.00"></div>`) : ""}
    </section>
    <section><div class="step-label"><b>Reason</b></div>
      <div class="chipsw">${PAY_REASONS.map((r) => `<button class="chip lg" data-pay="reason" data-v="${esc(r)}" aria-pressed="${P.reason === r}">${esc(r)}</button>`).join("")}</div>
      <div class="grid2" style="margin-top:10px"><div class="field"><label for="pay-note">Note <span class="hint">(optional)</span></label><input id="pay-note" maxlength="80" value="${esc(P.note)}" placeholder="e.g. RO 4471"></div>
      <div class="field"><label for="pay-date">Date</label><input id="pay-date" type="date" value="${esc(P.date)}"></div></div>
    </section>
    <div class="savebar"><div class="total" id="pay-total">${payTotalHTML(c)}</div>
      <button class="btn bigbtn" id="pay-save" data-pay="save" ${c.ok ? "" : "disabled"}>${payBtnText(c)}</button>
      <div class="msg" id="pay-msg" role="status" style="text-align:center"></div></div>
    <section class="sec"><div class="sec-head"><h2>Recent at ${esc(storeName(P.storeId))}</h2><span class="hint">${esc(monthLabel())}</span></div>
      <div class="list">${recent.length ? recent.map((e) => txRow(e, true)).join("") : `<div class="empty">No pay logged here this month.</div>`}</div></section>
  </div>`;
}
/* Payroll list (admin): pay entries not yet entered in payroll, from any month. */
const fmtDay = (d) => (d ? new Date(String(d).slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");
function payMeta(e) {
  return `<span class="pill neutral">${esc(catName(e.category_id))}</span>${e.hours ? `<span class="num">${esc(+e.hours)} hrs × ${money2(num(e.rate))}</span>·` : ""}<span>${esc(storeName(e.store_id))}</span>·<span>${esc(fmtDay(e.spent_on))}</span>${e.vendor ? `·<span>${esc(e.vendor)}</span>` : ""}·<span>${esc(nameOf(e.created_by))}</span>`;
}
function vQueue() {
  if (S.queueErr) return `<div class="card"><h2>Payroll list unavailable</h2><p class="hint">${esc(S.queueErr)}</p></div>`;
  const q = S.queue, total = q.reduce((a, e) => a + num(e.amount), 0);
  return `<section class="card"><div class="sec-head"><div><div class="label">To enter in payroll</div><div class="hero-big num" style="font-size:40px">${money2(total)}</div><div class="hint">${q.length} entr${q.length === 1 ? "y" : "ies"} · all months</div></div>
      ${q.length > 1 ? `<button class="btn ghost sm" data-act="pr-all">Mark all ${q.length} entered</button>` : ""}</div>
      <p class="hint" style="margin:0">Tap <b>Entered</b> after you key it into payroll. It moves to history below; nothing is deleted.</p></section>
    <section class="sec"><div class="list">${q.length ? q.map((e) => `<div class="tx"><div class="tx-item">${esc(e.employee_name || "Employee")} · ${esc(e.item || "Pay")}</div><div class="tx-amt num">${money2(num(e.amount))}</div>
      <div class="tx-meta">${payMeta(e)}</div><button class="btn sm" data-act="pr-mark" data-id="${esc(e.id)}">Entered</button></div>`).join("")
      : `<div class="empty">All caught up. Nothing waiting to go into payroll.</div>`}</div></section>
    <section class="sec"><div class="sec-head"><h2>Recently entered</h2><span class="hint">last ${S.entered.length}</span></div>
      <div class="list">${S.entered.length ? S.entered.map((e) => `<div class="tx"><div class="tx-item">${esc(e.employee_name || "Employee")} · ${esc(e.item || "Pay")}</div><div class="tx-amt num">${money2(num(e.amount))}</div>
      <div class="tx-meta">${payMeta(e)}·<span class="pill good">Entered ${esc(fmtDay(e.processed_at))}${e.processed_by ? " · " + esc(nameOf(e.processed_by)) : ""}</span></div><button class="link" data-act="pr-undo" data-id="${esc(e.id)}">Undo</button></div>`).join("")
      : `<div class="empty">Nothing marked yet.</div>`}</div></section>`;
}
async function markEntered(ids, on) {
  const row = on ? { processed: true, processed_at: new Date().toISOString(), processed_by: S.me.id } : { processed: false, processed_at: null, processed_by: null };
  try { await must(sb.from("spend").update(row).in("id", ids)); await loadAll(); flash(on ? `Marked ${ids.length} entered.` : "Moved back to the list."); }
  catch (err) { flash(errText(err)); }
}
async function loadQueue() {
  S.queueErr = "";
  const ids = S.cats.filter((c) => c.pays_people).map((c) => c.id);
  if (!isAdmin() || !ids.length) { S.queue = []; S.entered = []; return; }
  try {
    [S.queue, S.entered] = await Promise.all([
      must(sb.from("spend").select("*").in("category_id", ids).eq("processed", false).order("spent_on").order("created_at")),
      must(sb.from("spend").select("*").in("category_id", ids).eq("processed", true).order("processed_at", { ascending: false }).limit(40)),
    ]);
  } catch (err) {
    S.queue = []; S.entered = [];
    S.queueErr = /processed/i.test(err.message || "") ? "The database update hasn't been run yet (migration 002)." : errText(err);
  }
}
function payTotalHTML(c) {
  if (S.pay.mode === "hours" && c.q > 0 && c.rate > 0) return `${money2(c.amt)}<small>${c.q} hrs × ${money2(c.rate)}/hr</small>`;
  return c.q > 0 && S.pay.mode === "dollars" ? `${money2(c.amt)}<small>${esc(c.name || "")}</small>` : `$0.00<small>&nbsp;</small>`;
}
const payBtnText = (c) => (c.ok ? `Add ${money2(c.amt)} for ${esc(c.name)}` : esc(c.why));
function payRefresh() {
  const c = payCalc(), b = $("#pay-save");
  if (!b) return;
  $("#pay-total").innerHTML = payTotalHTML(c);
  b.disabled = !c.ok; b.innerHTML = payBtnText(c);
  document.querySelectorAll('[data-pay="q"]').forEach((x) => x.setAttribute("aria-pressed", String(num(S.pay.qty) === num(x.dataset.v))));
}
async function paySave() {
  const P = S.pay, c = payCalc(), msg = $("#pay-msg"), b = $("#pay-save");
  if (!c.ok) return;
  b.disabled = true;
  const hours = P.mode === "hours";
  try {
    await must(sb.from("spend").insert({
      store_id: P.storeId, category_id: P.catId, item: P.reason || "Extra pay", vendor: P.note.trim() || null,
      amount: c.amt, spent_on: P.date || todayISO, employee_id: c.emp ? c.emp.id : null, employee_name: c.name,
      hours: hours ? c.q : null, rate: hours ? c.rate : null,
    }));
    ls.set("tsb-pay-store", P.storeId);
    const done = `Added ${money2(c.amt)} for ${c.name}.`;
    P.qty = ""; P.note = ""; P.empId = null; P.other = { first: "", init: "", rate: P.other.rate };
    await loadAll();
    say($("#pay-msg"), done);
  } catch (err) { say(msg, errText(err), 1); b.disabled = false; }
}
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-pay]"); if (!t) return;
  const P = S.pay, k = t.dataset.pay, v = t.dataset.v;
  if (k === "save") return paySave();
  if (k === "q") { P.qty = String(v); return payRefresh(); }
  if (k === "step") {
    const stepSize = P.mode === "hours" ? 0.5 : 5;
    P.qty = String(Math.max(0, round2(num(P.qty) + stepSize * Number(v))) || "");
    $("#pay-qty").value = P.qty; return payRefresh();
  }
  if (k === "store") { P.storeId = v; P.empId = null; }
  if (k === "cat") P.catId = v;
  if (k === "emp") P.empId = P.empId === v ? null : v;
  if (k === "mode") { if (P.mode !== v) P.qty = ""; P.mode = v; }
  if (k === "reason") P.reason = v;
  if (k === "view") { S.payView = v; window.scrollTo(0, 0); }
  render();
});
document.addEventListener("input", (e) => {
  const P = S.pay, id = e.target.id;
  if (id === "pay-qty") P.qty = e.target.value.replace(/[^0-9.]/g, "");
  else if (id === "pay-note") P.note = e.target.value;
  else if (id === "pay-date") P.date = e.target.value;
  else if (id === "o-first") P.other.first = e.target.value.replace(/[^A-Za-z' -]/g, "");
  else if (id === "o-init") { P.other.init = e.target.value.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 1); e.target.value = P.other.init; }
  else if (id === "o-rate") P.other.rate = e.target.value;
  else return;
  payRefresh();
});
document.addEventListener("change", (e) => {
  if (e.target.id === "pay-other-store" && e.target.value) { S.pay.storeId = e.target.value; S.pay.empId = null; render(); }
});

function empListSheet(storeId) {
  const s = S.stores.find((x) => x.id === storeId); if (!s) return;
  const list = S.employees.filter((e) => e.store_id === storeId).sort((a, b) => (b.active - a.active) || a.first_name.localeCompare(b.first_name));
  openSheet(`${head("Employees", esc(s.name))}
    <div class="list">${list.length ? list.map((e) => `<button class="row" data-act="emp-edit" data-id="${esc(e.id)}"><div><div class="row-name">${esc(empName(e))}</div><div class="row-meta num">${num(e.rate) > 0 ? money2(e.rate) + " per hour" : "No rate set"}</div></div><span class="pill ${e.active ? "good" : "neutral"}">${e.active ? "Active" : "Removed"}</span></button>`).join("") : `<div class="empty">No employees yet.</div>`}</div>
    <button class="btn bigbtn" data-act="emp-add" data-store2="${esc(storeId)}">+ Add employee</button>`, "form");
}
function empSheet(id, storeId) {
  const e = id === "new" ? { first_name: "", last_initial: "", rate: "", store_id: storeId, active: true } : S.employees.find((x) => x.id === id);
  if (!e) return;
  const stores = S.stores.filter((s) => canEditEmps(s.id));
  openSheet(`${head(id === "new" ? "Add employee" : esc(empName(e)), "First name + last initial only")}
    <form class="card" id="empForm" novalidate>
      <div class="other-emp"><div class="field"><label for="e-first">First name</label><input id="e-first" maxlength="30" value="${esc(e.first_name)}" autocomplete="off"></div>
      <div class="field"><label for="e-init">Last initial</label><input id="e-init" maxlength="1" value="${esc(e.last_initial)}" autocomplete="off" style="text-transform:uppercase;text-align:center"></div></div>
      <div class="field"><label for="e-rate">Hourly or flat rate ($ per hour)</label><input id="e-rate" inputmode="decimal" value="${esc(e.rate)}" placeholder="e.g. 18.00" style="font-size:24px;min-height:56px"><span class="hint">Used to turn hours into dollars on the Pay screen.</span></div>
      <div class="field"><label for="e-store">Store</label><select id="e-store">${stores.map((s) => `<option value="${esc(s.id)}" ${s.id === e.store_id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></div>
      ${id !== "new" ? `<label class="toggle"><input type="checkbox" id="e-active" ${e.active ? "checked" : ""}> Active (shows on the Pay screen)</label>` : ""}
      <button class="btn bigbtn" type="submit">${id === "new" ? "Add employee" : "Save"}</button>
      <div class="msg" id="e-msg" role="status"></div>
    </form>`, "form");
  const init = $("#e-init");
  init.addEventListener("input", () => { init.value = init.value.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 1); });
  $("#empForm").addEventListener("submit", async (ev) => {
    ev.preventDefault(); const m = $("#e-msg");
    const row = { first_name: $("#e-first").value.trim().replace(/\s+/g, " "), last_initial: init.value.trim().toUpperCase(), rate: round2(Math.max(0, num($("#e-rate").value))), store_id: $("#e-store").value };
    if (!row.first_name) return say(m, "Enter their first name.", 1);
    if (row.first_name.includes(" ")) return say(m, "First name only. Put the last initial in the next box.", 1);
    if (!/^[A-Z]$/.test(row.last_initial)) return say(m, "Enter one letter for the last initial.", 1);
    if ($("#e-active")) row.active = $("#e-active").checked;
    try {
      if (id === "new") { const r = await must(sb.from("employees").insert(row).select().single()); S.pay.empId = r.id; S.pay.storeId = r.store_id; }
      else await must(sb.from("employees").update(row).eq("id", id));
      closeSheet(); await loadAll(); flash(id === "new" ? `${row.first_name} ${row.last_initial}. added.` : "Saved.");
    } catch (err) { say(m, errText(err), 1); }
  });
}

/* ---------- 5. Sheets ---------- */
function openSheet(html, kind, id) {
  S.sheet = { kind, id };
  $("#sheetRoot").innerHTML = `<div class="scrim" id="scrim"><div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div></div>`;
  $("#scrim").addEventListener("click", (e) => { if (e.target.id === "scrim" || e.target.closest("[data-close]")) closeSheet(); });
}
function closeSheet() { $("#sheetRoot").innerHTML = ""; S.sheet = null; }
const head = (t, sub) => `<div class="sheet-head"><div>${sub ? `<div class="label">${sub}</div>` : ""}<h2>${t}</h2></div><button class="x" type="button" data-close aria-label="Close">×</button></div>`;
const say = (el, t, err) => { if (!el) return; el.className = "msg " + (err ? "err" : "ok"); el.textContent = t; };

function catSheet(id) {
  const c = S.cats.find((x) => x.id === id); if (!c) return closeSheet();
  const p = pace(), b = catBudget(c), sp = mktSpent(id), k = status(sp, b, p.pct);
  const share = S.stores.length ? b / S.stores.length : 0;
  const byStore = visibleStores().map((s) => ({ s, sp: spentOf([s.id], [id]) })).filter((x) => x.sp > 0).sort((a, z) => z.sp - a.sp);
  const items = S.spend.filter((e) => e.category_id === id).sort((a, z) => String(z.spent_on).localeCompare(String(a.spent_on)) || String(z.created_at).localeCompare(String(a.created_at))).slice(0, 20);
  openSheet(`${head(esc(c.name), esc(monthLabel()))}
    <div class="card"><div><div class="cat-amt num ${sp > b ? "bad" : ""}" style="font-size:36px">${money(b - sp)} left</div><div class="cat-of num">${money(sp)} spent of ${money(b)} · whole market</div></div>${bar(sp, b, p.pct, k)}</div>
    <div class="sec"><div class="sec-head"><h3>${seesAll() ? "By store" : "Your stores"}</h3>${share > 0 ? `<span class="hint num">Share ${money(share)} each</span>` : ""}</div>
      <div class="list">${byStore.length ? byStore.map((x) => `<div class="row"><div class="row-name">${esc(x.s.name)}</div><div class="right"><div class="row-amt num">${money(x.sp)}</div>${share > 0 && x.sp > share * SHARE_FLAG ? `<span class="pill warn">Above share</span>` : ""}</div></div>`).join("") : `<div class="empty">No spending yet this month.</div>`}</div></div>
    <div class="sec"><h3>Latest</h3><div class="list">${items.length ? items.map((e) => txRow(e, false)).join("") : `<div class="empty">Nothing logged.</div>`}</div></div>`, "cat", id);
}
function catEditSheet(id) {
  const c = id === "new" ? { name: "", monthly_budget: "", pays_people: false } : S.cats.find((x) => x.id === id); if (!c) return;
  openSheet(`${head(id === "new" ? "Add category" : esc(c.name), "Category")}
    <form class="card" id="catEdit" novalidate>
      <div class="field"><label for="ce-name">Name</label><input id="ce-name" maxlength="30" value="${esc(c.name)}"></div>
      <div class="field"><label for="ce-bud">Monthly budget for the whole market ($)</label><input id="ce-bud" inputmode="decimal" value="${esc(c.monthly_budget === "" ? "" : num(c.monthly_budget))}" placeholder="0" style="font-size:24px;min-height:56px"></div>
      <label class="toggle"><input type="checkbox" id="ce-pay" ${c.pays_people ? "checked" : ""}> Paid to employees (logged on the Pay tab)</label>
      <div class="btn-row"><button class="btn" type="submit">${id === "new" ? "Add category" : "Save"}</button>${id !== "new" ? `<button class="btn danger" type="button" id="ce-del">Remove</button>` : ""}</div>
      <div class="msg" id="ce-msg" role="status"></div>
    </form>`, "form");
  $("#catEdit").addEventListener("submit", async (e) => {
    e.preventDefault(); const m = $("#ce-msg"), name = $("#ce-name").value.trim();
    if (!name) return say(m, "Enter a name.", 1);
    if (S.cats.some((x) => !x.archived && x.id !== id && x.name.toLowerCase() === name.toLowerCase())) return say(m, "That category already exists.", 1);
    const row = { name, monthly_budget: round2(Math.max(0, num($("#ce-bud").value))), pays_people: $("#ce-pay").checked };
    try {
      if (id === "new") { row.sort = S.cats.reduce((a, x) => Math.max(a, x.sort || 0), 0) + 1; await must(sb.from("categories").insert(row)); }
      else await must(sb.from("categories").update(row).eq("id", id));
      closeSheet(); await loadAll(); flash("Saved.");
    } catch (err) { say(m, /monthly_budget/.test(err.message || "") ? "Run database update 003 first." : errText(err), 1); }
  });
  const d = $("#ce-del");
  if (d) d.addEventListener("click", async () => {
    if (!d.dataset.armed) { d.dataset.armed = 1; d.textContent = "Tap again to remove"; return; }
    try { await must(sb.from("categories").update({ archived: true }).eq("id", id)); closeSheet(); await loadAll(); flash(`${c.name} removed. Past entries stay in history.`); } catch (err) { say($("#ce-msg"), errText(err), 1); }
  });
}
function editStoreSheet(id) {
  const s = id === "new" ? { name: "", manager_id: "" } : S.stores.find((x) => x.id === id); if (!s) return;
  const mgrs = Object.values(S.people).filter((p) => p.role === "manager" || p.id === s.manager_id).sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""));
  openSheet(`${head(id === "new" ? "Add store" : "Edit " + esc(s.name), "Store")}
    <form class="card" id="storeForm" novalidate>
      <div class="field"><label for="s-name">Store name</label><input id="s-name" maxlength="60" value="${esc(s.name)}" placeholder="e.g. Sandy"></div>
      <div class="field"><label for="s-mgr">Area manager</label><select id="s-mgr"><option value="">Unassigned</option>${mgrs.map((p) => `<option value="${esc(p.id)}" ${p.id === s.manager_id ? "selected" : ""}>${esc(p.full_name || p.email)}</option>`).join("")}</select></div>
      <div class="btn-row"><button class="btn" type="submit">${id === "new" ? "Add store" : "Save changes"}</button>${id !== "new" ? `<button class="btn danger" type="button" id="s-del">Remove store</button>` : ""}</div>
      <div class="msg" id="s-msg" role="status"></div>
    </form>`, "form");
  $("#storeForm").addEventListener("submit", async (e) => {
    e.preventDefault(); const msg = $("#s-msg"), name = $("#s-name").value.trim();
    if (!name) return say(msg, "Enter a store name.", 1);
    try {
      const row = { name, manager_id: $("#s-mgr").value || null };
      if (id === "new") await must(sb.from("stores").insert(row));
      else await must(sb.from("stores").update(row).eq("id", id));
      closeSheet(); await loadAll();
    } catch (err) { say(msg, errText(err), 1); }
  });
  const d = $("#s-del");
  if (d) d.addEventListener("click", async () => {
    if (!d.dataset.armed) { d.dataset.armed = 1; d.textContent = "Tap again: removes store AND its purchase history"; return; }
    try { await must(sb.from("stores").delete().eq("id", id)); closeSheet(); await loadAll(); } catch (err) { say($("#s-msg"), errText(err), 1); }
  });
}
function addPersonSheet() {
  openSheet(`${head("Add person", "Team")}
    <form class="card" id="addForm" novalidate>
      <div class="field"><label for="a-name">Full name</label><input id="a-name" maxlength="60" autocomplete="off"></div>
      <div class="field"><label for="a-email">Email (their login)</label><input id="a-email" type="email" autocomplete="off"></div>
      <div class="field"><label for="a-pw">Temporary password</label><input id="a-pw" autocomplete="off" value="${esc(tempPassword())}"><span class="hint">At least 8 characters. Send it to them; they can change it after signing in.</span></div>
      ${roleSeg("manager")}
      <button class="btn" type="submit">Add person</button><div class="msg" id="a-msg" role="status"></div>
    </form>`, "form");
  $("#addForm").addEventListener("submit", async (e) => {
    e.preventDefault(); const msg = $("#a-msg");
    const body = { action: "create", full_name: $("#a-name").value.trim(), email: $("#a-email").value.trim(), password: $("#a-pw").value, role: $("#addForm").querySelector("input[name=role]:checked").value, can_move: false };
    if (!body.full_name) return say(msg, "Enter their name.", 1);
    if (!body.email.includes("@")) return say(msg, "Enter a valid email.", 1);
    if (body.password.length < 8) return say(msg, "Password must be at least 8 characters.", 1);
    try { await adminCall(body); closeSheet(); await loadAll(); flash(`${body.full_name} can now sign in with ${body.email}.`); } catch (err) { say(msg, err.message, 1); }
  });
}
function roleSeg(cur) {
  return `<div class="field"><span class="flabel">Role</span><div class="seg">${Object.entries(ROLE).map(([k, v]) => `<input type="radio" name="role" id="r-${k}" value="${k}" ${cur === k ? "checked" : ""}><label for="r-${k}">${v}</label>`).join("")}</div>
    <span class="hint">Everyone sees the market budget. Area Managers see purchases for their own stores only; District sees every store, read-only. Admins can change everything.</span></div>`;
}
function personSheet(uid) {
  const p = S.people[uid]; if (!p) return;
  const self = uid === S.me.id;
  const stores = S.stores.filter((s) => s.manager_id === uid).map((s) => s.name);
  openSheet(`${head(esc(p.full_name || p.email), esc(p.email || ""))}
    <form class="card" id="personForm" novalidate>
      <div class="field"><label for="p-name">Full name</label><input id="p-name" maxlength="60" value="${esc(p.full_name)}"></div>
      ${self ? "" : roleSeg(p.role)}
      <div class="hint">${stores.length ? "Assigned stores: " + stores.map(esc).join(", ") : "No stores assigned. Assign stores in Settings → Stores."}</div>
      <button class="btn" type="submit">Save</button><div class="msg" id="p-msg" role="status"></div>
    </form>
    <form class="card" id="pwForm" novalidate><h3>Reset password</h3>
      <div class="btn-row"><input id="p-pw" value="${esc(tempPassword())}" autocomplete="off" style="flex:2;min-width:0;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg)"><button class="btn" type="submit">Set password</button></div>
      <div class="msg" id="pw-msg" role="status"></div></form>
    ${self ? "" : `<div class="card"><h3>Access</h3><div class="btn-row">
      <button class="btn ${p.active ? "danger" : ""}" type="button" id="p-lock">${p.active ? "Lock out" : "Unlock"}</button>
      <button class="btn ghost" type="button" id="p-del">Remove person</button></div>
      <div class="msg" id="ac-msg" role="status"></div></div>`}`, "form");
  $("#personForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const row = { full_name: $("#p-name").value.trim() };
    if (!self) row.role = $("#personForm").querySelector("input[name=role]:checked").value;
    try { await must(sb.from("profiles").update(row).eq("id", uid)); closeSheet(); await loadAll(); flash("Saved."); } catch (err) { say($("#p-msg"), errText(err), 1); }
  });
  $("#pwForm").addEventListener("submit", async (e) => {
    e.preventDefault(); const pw = $("#p-pw").value;
    if (pw.length < 8) return say($("#pw-msg"), "Password must be at least 8 characters.", 1);
    try { await adminCall({ action: "reset_password", user_id: uid, password: pw }); say($("#pw-msg"), `New password set: ${pw}`); } catch (err) { say($("#pw-msg"), err.message, 1); }
  });
  if (self) return;
  $("#p-lock").addEventListener("click", async () => {
    try { await adminCall({ action: "set_active", user_id: uid, active: !p.active }); closeSheet(); await loadAll(); flash(p.active ? "Locked out." : "Unlocked."); } catch (err) { say($("#ac-msg"), err.message, 1); }
  });
  const d = $("#p-del");
  d.addEventListener("click", async () => {
    if (!d.dataset.armed) { d.dataset.armed = 1; d.textContent = "Tap again to remove"; return; }
    try { await adminCall({ action: "delete", user_id: uid }); closeSheet(); await loadAll(); flash("Removed."); } catch (err) { say($("#ac-msg"), err.message, 1); }
  });
}
function accountSheet() {
  if (!S.me) return;
  openSheet(`${head(esc(S.me.full_name || S.me.email), esc(ROLE[S.me.role] || ""))}
    <form class="card" id="myPw" novalidate><h3>Change my password</h3>
      <div class="field"><label for="n1">New password</label><input id="n1" type="password" autocomplete="new-password"></div>
      <div class="field"><label for="n2">Type it again</label><input id="n2" type="password" autocomplete="new-password"></div>
      <button class="btn" type="submit">Change password</button><div class="msg" id="my-msg" role="status"></div></form>
    <button class="btn ghost" type="button" id="signout">Sign out</button>`, "form");
  $("#myPw").addEventListener("submit", async (e) => {
    e.preventDefault(); const a = $("#n1").value, b = $("#n2").value, m = $("#my-msg");
    if (a.length < 8) return say(m, "Use at least 8 characters.", 1);
    if (a !== b) return say(m, "The two passwords don't match.", 1);
    const { error } = await sb.auth.updateUser({ password: a });
    if (error) return say(m, error.message, 1);
    $("#n1").value = $("#n2").value = ""; say(m, "Password changed.");
  });
  $("#signout").addEventListener("click", async () => { closeSheet(); await sb.auth.signOut(); });
}
function tempPassword() {
  const w = ["Shine", "Polish", "Detail", "Gloss", "Wax", "Buff", "Coat", "Clean"];
  return w[Math.floor(Math.random() * w.length)] + "-" + (1000 + Math.floor(Math.random() * 9000)) + "!";
}

/* ---------- 6. Saving & loading data ---------- */
async function must(q) { const { data, error } = await q; if (error) throw error; return data; }
async function adminCall(body) {
  const { data, error } = await sb.functions.invoke("admin-users", { body });
  if (error) {
    let m = "Couldn't reach the admin service. Is the admin-users function deployed? (SETUP.md step 4)";
    try { const j = await error.context.json(); if (j && j.error) m = j.error; } catch (_) {}
    throw new Error(m);
  }
  return data;
}
const errText = (e) => {
  const m = (e && e.message) || "";
  if (/row-level security|permission/i.test(m)) return "You don't have permission to do that.";
  if (/Failed to fetch|NetworkError/i.test(m)) return "No connection. Check your internet and try again.";
  return m || "Couldn't save. Try again.";
};
function flash(t) {
  const b = $("#banner"); b.hidden = false; b.style.background = "var(--good-soft)"; b.style.borderColor = "var(--good)"; b.textContent = t;
  clearTimeout(flash.t); flash.t = setTimeout(() => { b.hidden = true; b.removeAttribute("style"); }, 4000);
}
async function loadAll() {
  if (!S.me) return;
  try {
    const [cats, stores, people, spend] = await Promise.all([
      must(sb.from("categories").select("*").order("sort").order("created_at")),
      must(sb.from("stores").select("*").order("name")),
      must(sb.from("profiles").select("id,email,full_name,role,can_move,active")),
      must(sb.from("spend").select("*").gte("spent_on", monthStart()).lt("spent_on", nextMonthStart())),
      must(sb.from("employees").select("*").order("first_name")),
    ]).then((r) => { S.employees = r.pop(); return r; });
    S.cats = cats; S.stores = stores; S.spend = spend;
    // Market-wide totals (everyone sees the totals; purchase details stay limited by store).
    S.mkt = {}; S.mktErr = "";
    const { data: tot, error: totErr } = await sb.rpc("market_spent", { m: monthStart() });
    if (totErr) { S.mktErr = totErr.message || "error"; spend.forEach((e) => { S.mkt[e.category_id] = num(S.mkt[e.category_id]) + num(e.amount); }); }
    else (tot || []).forEach((t) => { S.mkt[t.category_id] = num(t.spent); });
    S.people = {}; people.forEach((p) => { S.people[p.id] = p; });
    if (S.people[S.me.id]) S.me = S.people[S.me.id];
    await loadQueue();
  } catch (err) {
    const b = $("#banner"); b.hidden = false; b.textContent = "Couldn't load the latest numbers: " + errText(err);
  }
  render();
}
async function saveCats(list) {
  try { for (const op of list) await must(op); await loadAll(); } catch (err) { flash(errText(err)); }
}
function exportCSV() {
  const ids = new Set(visibleStores().map((s) => s.id)), q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["Date", "Store", "Area manager", "Category", "Employee", "Item / reason", "Vendor/note", "Hours", "Rate", "Amount", "Logged by", "Entered in payroll"]];
  S.spend.filter((e) => ids.has(e.store_id)).sort((a, b) => String(a.spent_on).localeCompare(String(b.spent_on))).forEach((e) => {
    const s = S.stores.find((x) => x.id === e.store_id) || {};
    rows.push([e.spent_on, storeName(e.store_id), nameOf(s.manager_id), catName(e.category_id), e.employee_name || "", e.item, e.vendor, e.hours ?? "", e.rate ?? "", num(e.amount).toFixed(2), nameOf(e.created_by), e.processed ? String(e.processed_at || "").slice(0, 10) || "yes" : ""]);
  });
  const blob = new Blob([rows.map((r) => r.map(q).join(",")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `budget-spend-${monthStart().slice(0, 7)}.csv`;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

/* ---------- 7. Shell ---------- */
const ICON = {
  market: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-5"/>', home: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-5"/>',
  log: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>', stores: '<path d="M3 10l2-5h14l2 5"/><path d="M4 10v9h16v-9"/><path d="M9 19v-5h6v5"/>',
  pay: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9.5v5M18 9.5v5"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 19a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 19a6 6 0 0 0-2.5-4.9"/>',
};
const TABS = {
  admin: [["home", "Market"], ["pay", "Pay"], ["log", "Purchases"], ["settings", "Settings"]],
  district: [["home", "Market"], ["pay", "Pay"], ["log", "Purchases"]],
  manager: [["home", "Market"], ["pay", "Pay"], ["log", "Purchases"]],
};
const VIEWS = { home: vHome, pay: vPay, log: vLog, settings: vSettings };

function gate() {
  if (S.mode === "loading") return `<div class="gate"><div class="spin" aria-label="Loading"></div></div>`;
  if (S.mode === "login") return `<div class="gate"><form class="card login" id="loginForm" novalidate>
      <h2>Sign in</h2>
      <div class="field"><label for="l-email">Email</label><input id="l-email" type="email" autocomplete="username"></div>
      <div class="field"><label for="l-pw">Password</label><input id="l-pw" type="password" autocomplete="current-password"></div>
      <button class="btn" type="submit" id="l-go">Sign in</button>
      <div class="msg" id="l-msg" role="status"></div>
      <p class="hint" style="margin:0">Forgot your password? Ask your admin to reset it.</p></form></div>`;
  if (S.mode === "locked") return `<div class="gate"><h2>Access paused</h2><p>Your access has been turned off or hasn't been set up yet. Reach out to your Market President if you think this is a mistake.</p><button class="btn ghost" data-act="signout">Sign out</button></div>`;
  return null;
}
function render() {
  $("#monthLabel").textContent = S.month.toLocaleDateString("en-US", { month: "short", year: "numeric" });
  const g = gate(), tabs = TABS[S.mode];
  $("#who").textContent = S.me && !g ? `${S.me.full_name || S.me.email} · ${ROLE[S.me.role] || ""}` : S.mode === "login" ? (CFG.MARKET || "") + " market" : "";
  $("#who").disabled = !!g;
  $(".month").hidden = !!g;
  const vw = $("#view");
  if (g) { vw.innerHTML = g; vw.dataset.view = ""; $("#nav").hidden = true; bindGate(); return; }
  if (!tabs.some((t) => t[0] === S.tab)) S.tab = tabs[0][0];
  const typing = vw.dataset.view === S.tab && vw.querySelector("form") && vw.contains(document.activeElement) && document.activeElement.matches("input,select");
  if (!typing) { vw.innerHTML = VIEWS[S.tab](); vw.dataset.view = S.tab; bindView(); }
  $("#nav").hidden = false;
  $("#navIn").style.gridTemplateColumns = `repeat(${tabs.length},1fr)`;
  $("#navIn").innerHTML = tabs.map(([k, l]) => `<button type="button" data-tab="${k}" ${k === S.tab ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">${ICON[k]}</svg>${l}</button>`).join("");
  if (S.sheet && S.sheet.kind === "cat") catSheet(S.sheet.id);
}
function bindGate() {
  const f = $("#loginForm"); if (!f) return;
  f.addEventListener("submit", async (e) => {
    e.preventDefault(); const m = $("#l-msg"), btn = $("#l-go");
    const email = $("#l-email").value.trim(), password = $("#l-pw").value;
    if (!email || !password) return say(m, "Enter your email and password.", 1);
    btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email, password });
    btn.disabled = false;
    if (error) say(m, /banned/i.test(error.message) ? "Your access has been turned off. Contact your admin." : /invalid/i.test(error.message) ? "Email or password is wrong." : error.message, 1);
  });
}
function bindView() {
  const lf = $("#logForm");
  if (lf) lf.addEventListener("submit", async (e) => {
    e.preventDefault(); const msg = $("#f-msg"), btn = $("#f-save");
    const amt = Math.round(num($("#f-amt").value) * 100) / 100, item = $("#f-item").value.trim(), date = $("#f-date").value, storeId = $("#f-store").value, cat = (lf.querySelector("input[name=cat]:checked") || {}).value;
    if (!cat) return say(msg, "Pick a category.", 1);
    if (!item) return say(msg, "Say what it was for.", 1);
    if (!(amt > 0)) return say(msg, "Enter an amount greater than $0.", 1);
    if (!date) return say(msg, "Pick a date.", 1);
    btn.disabled = true;
    try {
      await must(sb.from("spend").insert({ store_id: storeId, category_id: cat, item, vendor: $("#f-vendor").value.trim() || null, amount: amt, spent_on: date }));
      ls.set("tsb-store", storeId); ls.set("tsb-cat", cat);
      $("#f-item").value = ""; $("#f-amt").value = ""; $("#f-vendor").value = "";
      const vis = visibleStores().some((s) => s.id === storeId);
      say(msg, `Saved ${money2(amt)} to ${storeName(storeId)} · ${catName(cat)}.${vis ? "" : " (Not one of your stores, so it won't show on your screen.)"}`);
      document.activeElement && document.activeElement.blur();
      loadAll();
    } catch (err) { say(msg, errText(err), 1); }
    btn.disabled = false;
  });

}

document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-tab],[data-catsheet],[data-act],[data-del]"); if (!t) return;
  if (t.dataset.tab) { S.tab = t.dataset.tab; closeSheet(); render(); window.scrollTo(0, 0); return; }
  if (t.dataset.catsheet) return catSheet(t.dataset.catsheet);
  if (t.dataset.del) {
    if (!t.classList.contains("armed")) { t.classList.add("armed"); t.textContent = "Tap to confirm"; return; }
    try { await must(sb.from(t.dataset.del).delete().eq("id", t.dataset.id)); await loadAll(); } catch (err) { t.textContent = "Couldn't remove"; }
    return;
  }
  const a = t.dataset.act, id = t.dataset.id;
  if (a === "edit-cat") return catEditSheet(id);
  if (a === "edit-store") return editStoreSheet(id);
  if (a === "add-person") return addPersonSheet();
  if (a === "edit-person") return personSheet(id);
  if (a === "csv") return exportCSV();
  if (a === "pr-mark") { t.disabled = true; return markEntered([id], true); }
  if (a === "pr-undo") return markEntered([id], false);
  if (a === "pr-all") { if (!t.dataset.armed) { t.dataset.armed = 1; t.textContent = `Confirm: mark all ${S.queue.length}`; return; } t.disabled = true; return markEntered(S.queue.map((e) => e.id), true); }
  if (a === "signout") return sb.auth.signOut();
  if (a === "emps") return empListSheet(id || S.pay.storeId);
  if (a === "emp-edit") return empSheet(id);
  if (a === "emp-add") return empSheet("new", t.dataset.store2 || S.pay.storeId);
  if (a === "restore-cat") return saveCats([sb.from("categories").update({ archived: false }).eq("id", id)]);

});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && S.sheet) closeSheet(); });
$("#who").addEventListener("click", accountSheet);
$("#prev").addEventListener("click", () => { S.month = new Date(S.month.getFullYear(), S.month.getMonth() - 1, 1); closeSheet(); loadAll(); });
$("#next").addEventListener("click", () => { S.month = new Date(S.month.getFullYear(), S.month.getMonth() + 1, 1); closeSheet(); loadAll(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.me) loadAll(); });

/* ---------- 8. Login & startup ---------- */
async function startSession(user) {
  if (S.loadedFor === user.id) return;
  S.loadedFor = user.id;
  const { data: me } = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
  if (!me || !me.active) { S.me = null; S.mode = "locked"; render(); return; }
  S.me = me; S.mode = me.role === "admin" ? "admin" : me.role === "district" ? "district" : "manager";
  S.tab = null;
  await loadAll();
}
sb.auth.onAuthStateChange((event, session) => {
  // Run outside the auth callback (Supabase recommends not awaiting inside it).
  setTimeout(() => {
    if (!session) { S.me = null; S.loadedFor = null; S.mode = "login"; closeSheet(); render(); return; }
    startSession(session.user);
  }, 0);
});
render();
})();
