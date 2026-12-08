// Merges daily walking miles sent from an iPhone Shortcut into data/walks.json.
// The payload arrives in the PAYLOAD environment variable (the dispatch's client_payload).
// "walker" says whose miles they are (lowercase name, e.g. "steve"); without it the
// miles go to config.json's defaultWalker. Accepted shapes:
//   {"walker": "steve", "days": {"2026-12-01": 4.21, "2026-12-02": "3.8"}}
//   {"days": [{"date": "2026-12-01", "miles": 4.21}]}
//   {"date": "2026-12-01", "miles": 4.21}
// Add "unit": "km" to send kilometres. A day sent again replaces the earlier figure,
// so re-sending the last week every day is safe.
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../data/walks.json", import.meta.url);
const CONFIG = JSON.parse(readFileSync(new URL("../config.json", import.meta.url), "utf8"));
const KM_PER_MI = 1.609344;

let payload = JSON.parse(process.env.PAYLOAD || "{}");
if (typeof payload.days === "string") payload.days = JSON.parse(payload.days);

let entries = [];
if (payload.days && Array.isArray(payload.days)) entries = payload.days.map((d) => [d.date, d.miles ?? d.distance]);
else if (payload.days && typeof payload.days === "object") entries = Object.entries(payload.days);
else if (payload.date) entries = [[payload.date, payload.miles ?? payload.distance]];

const toKm = String(payload.unit || "").toLowerCase().startsWith("k");
const walker = String(payload.walker || CONFIG.defaultWalker || "me").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
if (!/^[a-z0-9-]{1,24}$/.test(walker)) {
  console.log(`"${payload.walker}" doesn't work as a walker name. Use a short name like "steve".`);
  process.exit(1);
}

const data = JSON.parse(readFileSync(FILE, "utf8"));
data.walkers ||= {};
// move miles saved before family support onto the default walker
if (data.days) {
  const id = CONFIG.defaultWalker || "me";
  data.walkers[id] = { ...data.days, ...(data.walkers[id] || {}) };
  delete data.days;
}
const days = (data.walkers[walker] ||= {});

const accepted = [], rejected = [];
for (let [date, value] of entries) {
  date = String(date).trim().slice(0, 10);
  let miles = typeof value === "number" ? value : parseFloat(String(value).replace(",", "."));
  if (toKm) miles /= KM_PER_MI;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(miles) || miles < 0 || miles > 150) {
    rejected.push(`${date}=${value}`);
    continue;
  }
  days[date] = Math.round(miles * 100) / 100;
  accepted.push(`${date}=${days[date]}`);
}

data.walkers[walker] = Object.fromEntries(Object.entries(days).sort(([a], [b]) => (a < b ? -1 : 1)));
writeFileSync(FILE, JSON.stringify(data, null, 2) + "\n");
console.log(`Recorded ${accepted.length} day(s) for ${walker}: ${accepted.join(", ") || "none"}`);
if (rejected.length) console.log(`Skipped ${rejected.length} entry(ies) that didn't look right: ${rejected.join(", ")}`);
if (!accepted.length) process.exitCode = 1;
