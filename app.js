"use strict";
const $ = s => document.querySelector(s);

/* ---------- categories ---------- */
const CATS = [
  {id:"dental", label:"Dental", icon:"🦷", f:[["amenity",["dentist"]],["healthcare",["dentist"]]]},
  {id:"hospital", label:"Hospitals", icon:"🏥", f:[["amenity",["hospital"]],["healthcare",["hospital"]]]},
  {id:"clinic", label:"Clinics", icon:"🩺", f:[["amenity",["clinic","doctors"]],["healthcare",["clinic","doctor"]]]},
  {id:"gym", label:"Gyms", icon:"🏋️", f:[["leisure",["fitness_centre"]]]},
  {id:"cafe", label:"Cafes", icon:"☕", f:[["amenity",["cafe"]]]},
  {id:"restaurant", label:"Restaurants", icon:"🍽️", f:[["amenity",["restaurant","fast_food","food_court"]]]},
  {id:"hotel", label:"Hotels", icon:"🏨", f:[["tourism",["hotel","guest_house","hostel"]]]},
  {id:"pharmacy", label:"Pharmacies", icon:"💊", f:[["amenity",["pharmacy"]]]},
  {id:"office", label:"Offices", icon:"🏢", f:[["office",null]]},
  {id:"shop", label:"Retail shops", icon:"🛍️", f:[["shop",null]]},
];
const SERVERS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];
const PAGE = 36;
const DAY = 864e5;

const state = {center:null, places:[], view:[], shown:0, flags:new Set(), selected:new Set(["dental","hospital","clinic","gym","cafe","restaurant"]), busy:false};

/* ---------- small helpers ---------- */
function h(tag, attrs, ...kids){
  const el = document.createElement(tag);
  for (const [k,v] of Object.entries(attrs||{})){
    if (v==null || v===false) continue;
    if (k==="class") el.className = v;
    else if (k==="text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v===true ? "" : v);
  }
  for (const c of kids.flat()) if (c!=null) el.append(c);
  return el;
}
const store = {
  get(k, d){ try{ const v = localStorage.getItem(k); return v==null ? d : JSON.parse(v); }catch{ return d; } },
  set(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch{} },
};
const idbReady = new Promise((res, rej) => {
  try{
    const r = indexedDB.open("scrape-master", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("c");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }catch(e){ rej(e); }
});
idbReady.catch(()=>{});
const idb = (mode, fn) => idbReady.then(d => new Promise((res, rej) => {
  const tx = d.transaction("c", mode), rq = fn(tx.objectStore("c"));
  tx.oncomplete = () => res(rq.result); tx.onerror = () => rej(tx.error);
}));
const cacheGet = k => idb("readonly", s => s.get(k)).catch(()=>null);
const cacheSet = (k, v) => idb("readwrite", s => s.put(v, k)).catch(()=>{});

function status(msg, kind){ const s=$("#status"); s.textContent=msg||""; s.className="status"+(kind?" "+kind:""); }
function km(a,b,c,d){
  const R=6371, t=x=>x*Math.PI/180, dLat=t(c-a), dLon=t(d-b);
  const x=Math.sin(dLat/2)**2+Math.cos(t(a))*Math.cos(t(c))*Math.sin(dLon/2)**2;
  return 2*R*Math.asin(Math.sqrt(x));
}
function safeUrl(u){
  if (!u) return "";
  let s = u.trim(); if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = "https://"+s;
  try{ const x = new URL(s); return /^https?:$/.test(x.protocol) ? x.href : ""; }catch{ return ""; }
}

/* ---------- area -> coordinates ---------- */
async function locate(text){
  const m = text.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) return {lat:+m[1], lon:+m[2], label:`${(+m[1]).toFixed(4)}, ${(+m[2]).toFixed(4)}`};
  const key = "geo:"+text.toLowerCase();
  const hit = store.get(key); if (hit) return hit;
  const r = await fetch("https://nominatim.openstreetmap.org/search?format=json&limit=1&q="+encodeURIComponent(text));
  if (!r.ok) throw new Error("Could not look up that area ("+r.status+"). Try again, or type latitude, longitude.");
  const j = await r.json();
  if (!j.length) throw new Error("Area not found. Try 'locality, city' or tap 📍 to use your location.");
  const out = {lat:+j[0].lat, lon:+j[0].lon, label:j[0].display_name.split(",").slice(0,3).join(",")};
  store.set(key, out); return out;
}

/* ---------- fast search: staggered requests to several free servers ---------- */
function overpass(query, onTry){
  return new Promise((resolve, reject) => {
    const ctrls = [], started = new Set(); let done = false, failed = 0, lastErr = "";
    const fail = (i, why) => {
      if (done) return; lastErr = why; failed++;
      if (failed >= SERVERS.length) reject(new Error("The free map servers are busy ("+lastErr+"). Wait a minute and try again, or choose a smaller distance."));
      else start(i+1);
    };
    const start = i => {
      if (done || i >= SERVERS.length || started.has(i)) return;
      started.add(i); onTry && onTry(i);
      const c = new AbortController(); ctrls.push(c);
      const timer = setTimeout(() => c.abort(), 50000);
      setTimeout(() => start(i+1), 7000);           // slow server? ask the next one too
      fetch(SERVERS[i], {method:"POST", body:new URLSearchParams({data:query}), signal:c.signal})
        .then(r => { if (!r.ok) throw new Error("HTTP "+r.status); return r.json(); })
        .then(j => {
          if (done) return;
          if (j.remark && /error|timed out|out of memory/i.test(j.remark) && !(j.elements||[]).length) throw new Error("search too large");
          done = true; ctrls.forEach(x => x.abort()); resolve(j.elements || []);
        })
        .catch(e => fail(i, e.name==="AbortError" ? "timed out" : e.message))
        .finally(() => clearTimeout(timer));
    };
    start(0);
  });
}
function buildQuery(c, radius, ids){
  const parts = [];
  for (const cat of CATS) if (ids.includes(cat.id)) for (const [k,v] of cat.f)
    parts.push(`nwr(around:${radius},${c.lat},${c.lon})[${k}${v?`~"^(${v.join("|")})$"`:""}];`);
  return `[out:json][timeout:60];(${parts.join("")});out center tags;`;
}

/* ---------- turn raw map items into clean records ---------- */
function catOf(t){
  for (const c of CATS) for (const [k,v] of c.f){
    const val = t[k]; if (!val) continue;
    if (v===null ? val!=="no" : v.includes(val)) return c;
  }
  return null;
}
function toPlace(e, c){
  const t = e.tags||{}, lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
  const name = t.name || t["name:en"] || t.brand || "";
  const cat = catOf(t);
  if (!name || lat==null || !cat) return null;
  const many = (...ks) => [...new Set(ks.flatMap(k => (t[k]||"").split(";")).map(s => s.trim()).filter(Boolean))];
  const address = t["addr:full"] || ["addr:housenumber","addr:street","addr:suburb","addr:city","addr:postcode"].map(k=>t[k]).filter(Boolean).join(", ");
  return {
    id: e.type[0]+e.id, osm:`https://www.openstreetmap.org/${e.type}/${e.id}`,
    name, cat:cat.id, icon:cat.icon, catLabel:cat.label,
    phones: many("phone","contact:phone","mobile","contact:mobile"),
    emails: many("email","contact:email"),
    website: safeUrl(t.website || t["contact:website"] || ""),
    address, lat, lon, operator: t.operator||"",
    dist: km(c.lat, c.lon, lat, lon),
  };
}
const score = p => (p.phones.length?4:0)+(p.emails.length?2:0)+(p.website?1:0);

/* ---------- notes (owner / remarks) kept on this device ---------- */
const notes = store.get("notes", {});
let saveTimer;
function setNote(id, field, val){
  (notes[id] ||= {})[field] = val;
  clearTimeout(saveTimer); saveTimer = setTimeout(() => store.set("notes", notes), 300);
}

/* ---------- results view ---------- */
function applyFilters(){
  const q = $("#q").value.trim().toLowerCase();
  let v = state.places.filter(p =>
    (!q || p.name.toLowerCase().includes(q) || p.address.toLowerCase().includes(q)) &&
    (!state.flags.has("phone") || p.phones.length) &&
    (!state.flags.has("email") || p.emails.length) &&
    (!state.flags.has("website") || p.website));
  const s = $("#sort").value;
  v.sort(s==="name" ? (a,b)=>a.name.localeCompare(b.name) : s==="complete" ? (a,b)=>score(b)-score(a)||a.dist-b.dist : (a,b)=>a.dist-b.dist);
  state.view = v; state.shown = 0;
  $("#list").replaceChildren();
  $("#count").textContent = `${v.length} of ${state.places.length} places`;
  $("#csv").disabled = !v.length;
  more();
}
function more(){
  const slice = state.view.slice(state.shown, state.shown+PAGE);
  const frag = document.createDocumentFragment();
  for (const p of slice) frag.append(card(p));
  if (!state.view.length) frag.append(h("div",{class:"empty",text:"Nothing matches these filters."}));
  $("#list").append(frag);
  state.shown += slice.length;
  $("#more").hidden = state.shown >= state.view.length;
  $("#more").textContent = `Show more (${state.view.length-state.shown} left)`;
}
function card(p){
  const n = notes[p.id] || {};
  const badge = (on, t) => h("span",{class:"b"+(on?" on":""),text:(on?"✓ ":"")+t});
  const acts = [];
  if (p.phones[0]) acts.push(h("a",{class:"call",href:"tel:"+p.phones[0].replace(/[^\d+]/g,""),text:"Call"}));
  acts.push(h("a",{href:`https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}`,target:"_blank",rel:"noopener noreferrer",text:"Directions"}));
  if (p.website) acts.push(h("a",{href:p.website,target:"_blank",rel:"noopener noreferrer",text:"Website"}));
  if (p.emails[0]) acts.push(h("a",{href:"mailto:"+p.emails[0],text:"Email"}));
  const numbers = p.phones.length || p.emails.length ? h("p",{class:"nums"},
    p.phones.flatMap((x,i)=>[i?" · ":"", h("a",{href:"tel:"+x.replace(/[^\d+]/g,""),text:x})]),
    p.phones.length&&p.emails.length ? h("br") : null,
    p.emails.flatMap((x,i)=>[i?" · ":"", h("a",{href:"mailto:"+x,text:x})])) : null;
  return h("article",{class:"card"},
    h("div",{class:"head"}, h("span",{class:"ico",text:p.icon,"aria-hidden":"true"}),
      h("div",{}, h("h3",{text:p.name}), h("div",{class:"sub",text:`${p.catLabel} · ${p.dist<1?Math.round(p.dist*1000)+" m":p.dist.toFixed(1)+" km"} away`}))),
    h("p",{class:"addr"+(p.address?"":" none"),text:p.address||"Address not published"}),
    numbers,
    h("div",{class:"badges"}, badge(p.phones.length,"Phone"), badge(p.emails.length,"Email"), badge(p.website,"Website")),
    h("div",{class:"acts"}, acts),
    h("details",{open:(n.owner||n.note)?true:null}, h("summary",{text:"Owner name and notes"}),
      h("input",{type:"text",placeholder:"Owner name",value:n.owner||"","aria-label":"Owner name for "+p.name,onchange:e=>setNote(p.id,"owner",e.target.value)}),
      h("textarea",{placeholder:"Notes (called on…, spoke to…)","aria-label":"Notes for "+p.name,onchange:e=>setNote(p.id,"note",e.target.value)},n.note||"")));
}

/* ---------- CSV ---------- */
function cell(v){
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "\t"+s;   // stops spreadsheets running text as a formula
  return '"'+s.replace(/"/g,'""')+'"';
}
function downloadCsv(){
  const head = ["Name","Category","Phone","Email","Website","Address","Latitude","Longitude","Distance (km)","Google Maps","Operator (as published)","Owner name","Notes","OpenStreetMap"];
  const rows = state.view.map(p => { const n = notes[p.id]||{}; return [p.name,p.catLabel,p.phones.join("; "),p.emails.join("; "),p.website,p.address,p.lat,p.lon,p.dist.toFixed(2),
    `https://www.google.com/maps/search/?api=1&query=${p.lat}%2C${p.lon}`,p.operator,n.owner||"",n.note||"",p.osm]; });
  const text = "﻿"+[head,...rows].map(r=>r.map(cell).join(",")).join("\r\n");
  const name = "scrape master "+($("#area").value.replace(/[^\p{L}\p{N} ]/gu," ").replace(/\s+/g," ").trim()||"results")+".csv";
  const a = h("a",{href:URL.createObjectURL(new Blob([text],{type:"text/csv;charset=utf-8"})),download:name});
  document.body.append(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),4000);
}

/* ---------- search ---------- */
async function search(force){
  if (state.busy) return;
  const area = $("#area").value.trim(), ids = [...state.selected];
  if (!area) return status("Type an area, or tap 📍 to use your location.","err");
  if (!ids.length) return status("Pick at least one thing to find.","err");
  state.busy = true; $("#go").disabled = true; status("Finding the area…","busy");
  try{
    const c = await locate(area), radius = +$("#radius").value*1000;
    state.center = c;
    store.set("last", {area, radius:$("#radius").value, ids});
    const key = [c.lat.toFixed(4), c.lon.toFixed(4), radius, ids.slice().sort().join(",")].join("|");
    const hit = force ? null : await cacheGet(key);
    let els, fromCache = false;
    if (hit && Date.now()-hit.t < DAY){ els = hit.els; fromCache = true; }
    else{
      status("Searching near "+c.label+"… this can take 10–30 seconds on the free servers.","busy");
      els = await overpass(buildQuery(c, radius, ids), i => { if (i>0) status("First server is slow, trying another…","busy"); });
      cacheSet(key, {t:Date.now(), els});
    }
    const places = [], seen = new Set();
    for (const e of els){ const p = toPlace(e, c); if (p && !seen.has(p.id)){ seen.add(p.id); places.push(p); } }
    const skipped = els.length - places.length;
    state.places = places;
    $("#results").hidden = false;
    applyFilters();
    const ph = places.filter(p=>p.phones.length).length, em = places.filter(p=>p.emails.length).length;
    status(`${places.length} places near ${c.label}. ${ph} with phone, ${em} with email.`+(skipped?` ${skipped} unnamed items left out.`:"")+(fromCache?" Saved on this device (under a day old). To refresh, change the distance by 1 km and search again.":""));
    $("#results").scrollIntoView({behavior:"smooth", block:"start"});
  }catch(e){
    status(navigator.onLine ? e.message : "You are offline. Searches you made before still open; new ones need internet.","err");
  }finally{ state.busy = false; $("#go").disabled = false; }
}

/* ---------- wiring ---------- */
function drawCats(){
  const box = $("#cats"); box.replaceChildren();
  for (const c of CATS) box.append(h("button",{class:"chip",type:"button","aria-pressed":state.selected.has(c.id),text:`${c.icon} ${c.label}`,
    onclick:e=>{ state.selected.has(c.id) ? state.selected.delete(c.id) : state.selected.add(c.id); e.currentTarget.setAttribute("aria-pressed",state.selected.has(c.id)); }}));
}
function init(){
  const last = store.get("last");
  if (last){ $("#area").value = last.area||""; $("#radius").value = last.radius||3; state.selected = new Set(last.ids||[...state.selected]); }
  else $("#area").value = "Madhapur, Hyderabad";
  const rv = () => $("#rv").textContent = $("#radius").value+" km";
  $("#radius").addEventListener("input", rv); rv();
  drawCats();
  $("#all").onclick = () => { state.selected = new Set(CATS.map(c=>c.id)); drawCats(); };
  $("#none").onclick = () => { state.selected.clear(); drawCats(); };
  $("#go").onclick = e => search(e.shiftKey);
  $("#area").addEventListener("keydown", e => { if (e.key==="Enter") search(); });
  $("#loc").onclick = () => {
    if (!navigator.geolocation) return status("This device cannot share its location. Type an area instead.","err");
    status("Getting your location…","busy");
    navigator.geolocation.getCurrentPosition(
      p => { $("#area").value = `${p.coords.latitude.toFixed(5)}, ${p.coords.longitude.toFixed(5)}`; search(); },
      () => status("Location permission was declined. Type an area instead.","err"),
      {enableHighAccuracy:false, timeout:15000});
  };
  let ft; $("#q").addEventListener("input", () => { clearTimeout(ft); ft = setTimeout(applyFilters, 150); });
  $("#sort").onchange = applyFilters;
  document.querySelectorAll(".tog").forEach(b => { b.setAttribute("aria-pressed","false"); b.onclick = () => {
    const f = b.dataset.f; state.flags.has(f) ? state.flags.delete(f) : state.flags.add(f);
    b.setAttribute("aria-pressed", state.flags.has(f)); applyFilters(); }; });
  $("#more").onclick = more;
  $("#csv").onclick = downloadCsv;
  // load more automatically while scrolling
  new IntersectionObserver(es => { if (es[0].isIntersecting && !$("#more").hidden) more(); }, {rootMargin:"600px"}).observe($("#more"));

  // install button
  let deferred;
  addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferred = e; $("#install").hidden = false; });
  $("#install").onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $("#install").hidden = true; };
  addEventListener("appinstalled", () => { $("#install").hidden = true; });
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (!standalone && /iphone|ipad/i.test(navigator.userAgent)){
    $("#install").hidden = false; $("#install").textContent = "Add to Home Screen";
    $("#install").onclick = () => status("To install: tap the Share button in Safari, then 'Add to Home Screen'.");
  }
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register("sw.js").catch(()=>{});
}
init();
