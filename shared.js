// Shared data layer and date helpers for all pages.
// The live data is StaffLeave.xlsx in OneDrive, reached through the "Staff Leave API"
// Power Automate flow (window.API_URL in config.js). Every request carries the team PIN.
const LS = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
const CACHE_KEY = "staffLeave.cache.v2", PIN_KEY = "staffLeave.pin", WHO_KEY = "staffLeave.who";
const REMOTE = !!window.API_URL;

// ---- PIN prompt (once per device) ----
function askPin(message) {
  return new Promise(resolve => {
    let d = document.getElementById("pinDlg");
    if (!d) {
      d = document.createElement("dialog");
      d.id = "pinDlg"; d.className = "pin-dlg";
      d.innerHTML = `<form method="dialog">
        <h2>Staff Leave</h2>
        <p id="pinMsg"></p>
        <label class="f"><span>Team PIN</span><input id="pinIn" inputmode="numeric" autocomplete="off" required></label>
        <label class="f"><span>Your name <i>(shown in the Excel file as who made changes)</i></span><input id="whoIn" autocomplete="name"></label>
        <button class="btn primary big" value="ok">Continue</button>
      </form>`;
      document.body.appendChild(d);
      d.addEventListener("cancel", e => e.preventDefault());
    }
    d.querySelector("#pinMsg").textContent = message || "Enter the team PIN to see and update staff leave. You only need to do this once on this device.";
    d.querySelector("#whoIn").value = LS.get(WHO_KEY) || "";
    d.querySelector("#pinIn").value = "";
    d.onclose = () => {
      const pin = d.querySelector("#pinIn").value.trim();
      LS.set(WHO_KEY, d.querySelector("#whoIn").value.trim());
      if (!pin) return resolve(askPin(message));
      LS.set(PIN_KEY, pin); resolve(pin);
    };
    d.showModal();
    setTimeout(() => d.querySelector("#pinIn").focus(), 50);
  });
}

// ---- API calls to the Power Automate flow ----
const Api = {
  async call(action, extra = {}, asBlob = false) {
    let pin = window.API_PIN || LS.get(PIN_KEY) || await askPin();
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(window.API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin, action, ...extra })
      });
      if (res.status === 401 && !window.API_PIN) { LS.del(PIN_KEY); pin = await askPin("That PIN didn't work. Please check it and try again."); continue; }
      if (!res.ok) throw new Error(`The leave file couldn't be reached (${res.status}). Try again in a minute.`);
      return asBlob ? res.blob() : res.headers.get("content-type")?.includes("json") ? res.json() : res.text();
    }
    throw new Error("Wrong PIN.");
  }
};

// Excel row <-> app row
const xlDate = v => {
  if (v == null || v === "") return "";
  if (typeof v === "number") return candISO(dateCandidates(v)[0]) || "";
  const s = String(v); if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d+(\.\d+)?$/.test(s)) return candISO(dateCandidates(+s)[0]) || "";
  return smartRange(s, s).from || "";
};
const fromExcel = x => ({
  uid: String(x["UID"] || "").trim(), id: String(x["Emp No"] ?? "").trim(), name: String(x["Name"] || "").trim(),
  dept: String(x["Department"] || "").trim(), from: xlDate(x["From"]), to: xlDate(x["To"]),
  approved: /^(yes|true|1)$/i.test(String(x["Approved"] || "").trim()), photo: String(x["Approval form"] || "").trim(),
  by: x["Updated by"] || "", at: x["Updated at"] || "", type: String(x["Leave type"] || "").trim()
});
const toExcel = r => ({
  "UID": r.uid, "Emp No": r.id, "Name": r.name, "Department": r.dept || "Not given", "From": r.from, "To": r.to,
  "Days": leaveDays(r) ?? "", "Approved": r.approved ? "Yes" : "No", "Approval form": r.photo || "",
  "Updated by": LS.get(WHO_KEY) || "Staff Leave site", "Leave type": r.type || ""
});
const LEAVE_TYPES = ["Sick leave", "Personal leave", "Going home leave"];

const Store = {
  // last known data, for instant display while the live copy loads
  cached() {
    try {
      const c = JSON.parse(LS.get(CACHE_KEY));
      if (c) { if (c.holidays?.length) setHolidays(c.holidays); if (c.balances) BALANCES = c.balances; if (c.staff) STAFF = c.staff; return (c.rows || []).filter(r => String(r.name || "").trim()); }
    } catch (e) {}
    return REMOTE ? null : (window.SEED_LEAVES || []).map((r, i) => ({ ...r, uid: r.uid || `s-${r.id}-${r.from}-${i}` }));
  },
  keep(rows, holidays, balances) {
    let old = {}; try { old = JSON.parse(LS.get(CACHE_KEY)) || {}; } catch (e) {}
    LS.set(CACHE_KEY, JSON.stringify({ rows, holidays: holidays || old.holidays || [], balances: balances || old.balances || [], staff: STAFF.length ? STAFF : old.staff || [], savedAt: balances ? Date.now() : old.savedAt }));
  },
  async refresh() {
    if (!REMOTE) return Store.cached();
    Sync.set("busy");
    let r;
    try { r = await Api.call("list"); }
    catch (err) { Sync.set("fail"); throw err; }
    const rows = (r.leaves || []).map(fromExcel).filter(x => x.uid && x.name);
    const holidays = (r.holidays || []).map(h => ({ date: xlDate(h["Date"]), name: h["Holiday"], tentative: /^yes$/i.test(h["Tentative"] || "") })).filter(h => h.date);
    if (holidays.length) setHolidays(holidays);
    BALANCES = (r.balances || []).map(b => ({
      id: String(b["Emp No"] ?? "").trim(), name: String(b["Name"] || "").replace(/\s+/g, " ").trim(),
      dept: String(b["Department"] || "").trim(), bal: parseFloat(b["Balance"]) || 0, asOf: xlDate(b["As of"]) || "2026-10-31",
      adj: parseFloat(b["Not deducted by payroll"]) || 0
    })).filter(b => b.id || b.name);   // rows without an employee number are matched by name
    const sm = r.staff || r.staffMaster || [];
    STAFF = sm.map(x => ({
      id: String(x["Emp No_x002e_"] ?? x["Emp No."] ?? x["Emp No"] ?? "").trim(), name: String(x["Employee Name"] || x["Name"] || "").replace(/\s+/g, " ").trim(),
      dept: String(x["Department"] || "").trim(), plant: String(x["Plant"] || "").trim(), title: String(x["Designation"] || "").trim(), doj: xlDate(x["DOJ"])
    })).filter(x => x.name);   // people with no employee number are kept and matched by name
    Store.keep(rows, holidays, BALANCES);
    Sync.set("ok");
    return rows;
  },
  async upsert(row, rows) {
    if (REMOTE) await Api.call("save", { row: toExcel(row) });
    Store.keep(rows);
  },
  async remove(row, rows) {
    if (REMOTE) await Api.call("delete", { uid: row.uid });
    Store.keep(rows);
  }
};

// ---- Staff master: the list of current employees (Emp No, name, department, joining date) ----
// Whoever is in the Staff Master table is "current": new rows appear, removed rows disappear.
let STAFF = [];
const normName = n => String(n || "").replace(/\s+/g, " ").trim().toLowerCase();
// Find a Staff Master row by employee number, or by name when there is no number
const staffById = (id, name) => {
  id = String(id || "").trim();
  return (id && STAFF.find(x => x.id === id)) || (name && STAFF.find(x => normName(x.name) === normName(name))) || undefined;
};
const staffName = (id, name) => (staffById(id, name) || (id && BALANCES.find(x => x.id === String(id).trim())) || {}).name || "";
const staffDept = (id, name) => (staffById(id, name) || {}).dept || "";
// Plant from Staff Master; "Not set" when the cell is blank or the person isn't in Staff Master
const NO_PLANT = "Not set";
const staffPlant = (id, name) => (staffById(id, name) || {}).plant || NO_PLANT;
// Options for a Plant dropdown, rebuilt from Staff Master every load (so new plants appear by themselves)
function plantOptions(sel, current) {
  const plants = [...new Set(STAFF.map(p => p.plant || NO_PLANT))].sort((a, b) => a === NO_PLANT ? 1 : b === NO_PLANT ? -1 : a.localeCompare(b));
  sel.innerHTML = `<option value="">All plants</option>` + plants.map(p => `<option${p === current ? " selected" : ""}>${esc(p)}</option>`).join("");
  if (current && !plants.includes(current)) sel.value = "";
}
const staffList = () => STAFF.length ? STAFF : BALANCES.map(b => ({ id: b.id, name: b.name, dept: b.dept }));

// ---- Leave balances ----
// Current balance = balance on the "As of" date (31 Oct 2026)
//                 - leave before that date that payroll did not deduct ("Not deducted by payroll")
//                 + 2.5 added at the end of every month after it (for new joiners: every month-end after joining)
//                 - approved leave days taken each month (up to today).
// Approved leave still to come is reported separately as "booked".
let BALANCES = [];
const ACCRUAL = 2.5, BAL_AS_OF = "2026-10-31";
const overlapDays = (r, a, b) => {
  const s = effStart(r); if (!s) return 0;
  const from = s > a ? s : a, to = r.to < b ? r.to : b;
  return to >= from ? daysBetween(from, to) + 1 : 0;
};
// Opening position for one employee: from the Balances sheet, or 0 from the joining date for someone who joined after it
function openingOf(id, name) {
  id = String(id || "").trim();
  const st = staffById(id, name), nm = normName(name || (st && st.name));
  const b = (id && BALANCES.find(x => x.id === id)) || (!id && nm && BALANCES.find(x => !x.id && normName(x.name) === nm)) || undefined;
  if (b) return { bal: b.bal, adj: b.adj || 0, start: b.asOf || BAL_AS_OF, source: "sheet" };
  if (st && st.doj && st.doj > BAL_AS_OF) return { bal: 0, adj: 0, start: toISO(addDays(fromISO(st.doj), -1)), source: "joiner" };
  return null; // employee with no opening balance on file
}
// Months after 31 Oct 2026 up to the current month
function balanceMonths(asOf = BAL_AS_OF, today = toISO(new Date())) {
  const out = []; const a = fromISO(asOf);
  for (let d = new Date(a.getFullYear(), a.getMonth() + 1, 1); toISO(d) <= today; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    out.push({ key: toISO(d).slice(0, 7), label: `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`, start: toISO(d), end: toISO(end) });
  }
  return out;
}
// Per month: added (2.5 once the month has ended) and taken (approved leave days in that month, up to today)
function monthlyLedger(id, rows, today = toISO(new Date()), name = "") {
  const o = openingOf(id, name); if (!o) return null;
  id = String(id || "").trim();
  const nm = normName(name);
  // With a number: that number's leave. Without one (Staff Master blank): leave logged under the same name
  const mine = rows.filter(r => r.approved && validRange(r) && (id ? String(r.id).trim() === id : nm && normName(r.name) === nm));
  const after = toISO(addDays(fromISO(o.start), 1));
  const months = balanceMonths(BAL_AS_OF, today).map(m => {
    const a = m.start > after ? m.start : after, e = m.end < today ? m.end : today;
    return { ...m, added: m.end <= today && m.end >= after ? ACCRUAL : 0, taken: a <= e ? mine.reduce((n, r) => n + overlapDays(r, a, e), 0) : 0 };
  });
  const tomorrow = toISO(addDays(fromISO(today), 1));
  const booked = mine.reduce((n, r) => n + overlapDays(r, tomorrow > after ? tomorrow : after, "9999-12-31"), 0);
  const current = o.bal - o.adj + months.reduce((n, m) => n + m.added - m.taken, 0);
  return { opening: o.bal, adj: o.adj, source: o.source, start: o.start, months, booked, current };
}
function balanceOf(id, rows, today = toISO(new Date()), name = "") {
  const L = monthlyLedger(id, rows, today, name); if (!L) return null;
  return { bal: L.current, opening: L.opening, adj: L.adj, booked: L.booked, used: L.months.reduce((n, m) => n + m.taken, 0) };
}
const fmtBal = n => (Math.round(n * 100) / 100).toString();   // exact, e.g. 3.25

const uid = () => "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---- Dates (all handled as local dates, ISO strings YYYY-MM-DD) ----
const pad = n => String(n).padStart(2, "0");
const toISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromISO = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const validISO = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(fromISO(s));
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const daysBetween = (a, b) => Math.round((fromISO(b) - fromISO(a)) / 86400000);
// Company calendar: Saturday is a working day, Sunday is off, plus public holidays.
const HOLIDAYS = {};
let HOLIDAY_ROWS = [];
function setHolidays(list) {
  Object.keys(HOLIDAYS).forEach(k => delete HOLIDAYS[k]);
  HOLIDAY_ROWS = list.slice();
  list.forEach(h => { HOLIDAYS[h.date] = h.name + (h.tentative ? " (tentative)" : ""); });
}
setHolidays(window.HOLIDAY_LIST || []);
const isSunday = s => fromISO(s).getDay() === 0;
const isOffDay = s => isSunday(s) || !!HOLIDAYS[s];
const validRange = r => validISO(r.from) && validISO(r.to) && r.to >= r.from;
// Leave starts on the first working day: Sundays/holidays at the very start don't count.
function effStart(r) {
  if (!validRange(r)) return null;
  let d = r.from;
  while (d <= r.to && isOffDay(d)) d = toISO(addDays(fromISO(d), 1));
  return d <= r.to ? d : null;
}
// Calendar days: last day - (first working day) + 1
const leaveDays = r => {
  if (!validRange(r)) return null;
  const s = effStart(r);
  return s ? daysBetween(s, r.to) + 1 : 0;
};
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const fmt = s => { if (!validISO(s)) return "—"; const d = fromISO(s); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };

// Parse whatever a spreadsheet throws at us: Date objects, Excel serials,
// ISO strings, dd/mm/yyyy, mm/dd/yyyy, "5 Jan 2026". Returns {y,m,d} candidates.
function dateCandidates(v) {
  if (v == null || v === "") return [];
  if (v instanceof Date && !isNaN(v)) return [{ y: v.getFullYear(), m: v.getMonth() + 1, d: v.getDate() }];
  if (typeof v === "number" && v > 20000 && v < 80000) { // Excel serial
    const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
    return [{ y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }];
  }
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return [{ y: +m[1], m: +m[2], d: +m[3] }];
  if ((m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/))) {
    let y = +m[3]; if (y < 100) y += 2000;
    const a = +m[1], b = +m[2];
    const out = [];
    if (a <= 31 && b <= 12) out.push({ y, m: b, d: a });   // dd/mm (house default)
    if (a <= 12 && b <= 31 && a !== b) out.push({ y, m: a, d: b }); // mm/dd
    return out;
  }
  const t = new Date(s);
  if (!isNaN(t)) return [{ y: t.getFullYear(), m: t.getMonth() + 1, d: t.getDate() }];
  return [];
}

const candISO = c => {
  const d = new Date(c.y, c.m - 1, c.d);
  return (d.getMonth() === c.m - 1 && d.getDate() === c.d) ? toISO(d) : null;
};

// Pick the from/to pair that makes sense: valid dates, to >= from, shortest sane span.
// Also repairs year typos (2016, 1026) using the other date's year.
function smartRange(fromRaw, toRaw) {
  const F = dateCandidates(fromRaw), T = dateCandidates(toRaw);
  const fixYear = (c, ref) => (ref && (c.y < 2000 || Math.abs(c.y - ref.y) > 1)) ? { ...c, y: ref.y } : c;
  let best = null;
  for (const f of F) for (const t0 of T) {
    for (const t of [t0, fixYear(t0, f), { ...fixYear(t0, f), y: f.y + 1 }]) {
      const a = candISO(f), b = candISO(t);
      if (!a || !b || b < a) continue;
      const span = daysBetween(a, b);
      if (span > 180) continue;
      const score = span + (F.indexOf(f) + T.indexOf(t0)) * 0.5; // prefer dd/mm on ties
      if (!best || score < best.score) best = { from: a, to: b, score };
    }
  }
  if (best) return { from: best.from, to: best.to };
  return { from: F[0] ? candISO(F[0]) || "" : "", to: "" };
}

// ---- Approval document photos (kept in this browser's IndexedDB) ----
const Docs = (() => {
  let dbp = null;
  const db = () => dbp ||= new Promise((ok, fail) => {
    const req = indexedDB.open("staffLeaveDocs", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("docs");
    req.onsuccess = () => ok(req.result); req.onerror = () => fail(req.error);
  });
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((ok, fail) => {
      const t = d.transaction("docs", mode), r = fn(t.objectStore("docs"));
      t.oncomplete = () => ok(r && r.result); t.onerror = () => fail(t.error);
    });
  };
  return {
    get: k => tx("readonly", s => s.get(k)),
    put: (k, blob) => tx("readwrite", s => s.put(blob, k)),
    del: k => tx("readwrite", s => s.delete(k))
  };
})();

// Photos of signed forms: saved to OneDrive "Approval forms" via the flow, cached on this device
const blobToBase64 = b => new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = fail; r.readAsDataURL(b); });
// The sheet's "Approval form" column holds the photo's OneDrive link (older rows may hold just the file name)
const PHOTO_FOLDER_URL = window.PHOTO_FOLDER_URL || "";
const photoName = v => { v = String(v || "").trim(); if (!v) return ""; try { return decodeURIComponent(v.split("?")[0].split("/").pop()); } catch (e) { return v.split("/").pop(); } };
const photoLink = v => { v = String(v || "").trim(); if (!v) return ""; return /^https?:/i.test(v) ? v : PHOTO_FOLDER_URL ? PHOTO_FOLDER_URL + encodeURIComponent(v) : ""; };
const Photos = {
  async upload(uidv, blob) {
    const name = `${uidv}-${Date.now()}.jpg`;
    if (REMOTE) await Api.call("putPhoto", { name, data: await blobToBase64(blob) });
    await Docs.put(name, blob).catch(() => {});
    return photoLink(name) || name;   // stored in the sheet as a link
  },
  async get(v) {
    const name = photoName(v);
    if (!name) return null;
    const cached = await Docs.get(name).catch(() => null);
    if (cached) return cached;
    if (!REMOTE) return null;
    const blob = await Api.call("getPhoto", { name }, true);
    if (blob && blob.size) await Docs.put(name, blob).catch(() => {});
    return blob;
  }
};

// Shrink a photo to max 1600px JPEG so storage stays small
function shrinkImage(file, max = 1600) {
  return new Promise((ok, fail) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob(b => b ? ok(b) : fail(new Error("Could not read that image")), "image/jpeg", 0.8);
    };
    img.onerror = () => { URL.revokeObjectURL(url); fail(new Error("Could not read that image")); };
    img.src = url;
  });
}

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Theme toggle shared by both pages
// Shows in the header whether the figures on screen are live from the Excel file or a saved copy
const Sync = {
  set(state) {
    const el = document.getElementById("sync"); if (!el) return;
    let at = null; try { at = (JSON.parse(LS.get(CACHE_KEY)) || {}).savedAt; } catch (e) {}
    const t = at ? new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
    const now = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    const txt = { busy: "Updating from Excel…", ok: `Live from Excel · ${now}`, fail: `Excel not reachable · showing copy${t ? " from " + t : ""}` }[state];
    el.className = "sync " + state; el.hidden = false;
    el.innerHTML = `<i></i><span class="sync-long">${esc(txt)}</span><span class="sync-short">${state === "ok" ? "Live" : state === "busy" ? "Updating" : "Offline copy"}</span>`;
    el.title = txt;
  }
};
const initials = n => String(n || "?").trim().split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";
function initTheme() {
  document.querySelectorAll("[data-today]").forEach(el => el.textContent = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  const btn = document.getElementById("themeBtn");
  let saved = null;
  try { saved = localStorage.getItem("staffLeave.theme"); } catch (e) {}
  if (saved) document.documentElement.dataset.theme = saved;
  if (!btn) return;
  btn.addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme ||
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("staffLeave.theme", next); } catch (e) {}
  });
}
