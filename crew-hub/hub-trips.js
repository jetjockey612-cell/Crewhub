/* Crew Hub shared trip store.
   Up to 3 imported trip sheets live in this device's localStorage. One is "active".
   Every tool reads the active trip through this file, so a PDF only has to be imported once.
   Each trip keeps the raw PDF text, so each tool can run its own existing parser on it. */
(function(){
  'use strict';
  var KEY = 'crewhub_trips_v1';
  var MAX = 3;
  var MON = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  var MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  var DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

  function load(){
    try {
      var o = JSON.parse(localStorage.getItem(KEY));
      if(o && Array.isArray(o.trips)) return o;
    } catch(e){}
    return { active: null, trips: [] };
  }
  function save(s){
    try { localStorage.setItem(KEY, JSON.stringify(s)); }
    catch(e){ return false; }
    try { window.dispatchEvent(new CustomEvent('hubtrips')); } catch(e){}
    return true;
  }

  function list(){ return load().trips; }
  function active(){
    var s = load();
    for(var i=0;i<s.trips.length;i++){ if(s.trips[i].id === s.active) return s.trips[i]; }
    return s.trips[0] || null;
  }
  function setActive(id){
    var s = load();
    if(s.trips.some(function(t){ return t.id === id; })){ s.active = id; save(s); }
  }
  function remove(id){
    var s = load();
    s.trips = s.trips.filter(function(t){ return t.id !== id; });
    if(s.active === id) s.active = s.trips.length ? s.trips[0].id : null;
    save(s);
    // each trip has its own saved work in every tool; drop it with the trip
    try {
      var drop = [];
      for(var i=0;i<localStorage.length;i++){
        var k = localStorage.key(i);
        if(k && (k.indexOf('crewhub_snap_') === 0 && k.slice(-id.length - 1) === '_' + id ||
                 k === 'fuelBurnCalculator_v1__' + id)) drop.push(k);
      }
      drop.forEach(function(k){ localStorage.removeItem(k); });
    } catch(e){}
  }

  // ---------- PDF reading ----------
  async function extract(file){
    if(!window.pdfjsLib) throw new Error('pdf');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js';
    var buf = await file.arrayBuffer();
    var doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    var items = [], text = '';
    for(var p = 1; p <= doc.numPages; p++){
      var page = await doc.getPage(p);
      var content = await page.getTextContent();
      var lastY = null, line = '';
      for(var k = 0; k < content.items.length; k++){
        var it = content.items[k];
        items.push(it.str);
        var y = it.transform[5];
        if(lastY !== null && Math.abs(y - lastY) > 2){ text += line + '\n'; line = ''; }
        line += it.str + ' ';
        lastY = y;
      }
      text += line + '\n\n';
    }
    var n = normalize(items, text);
    return { items: n.items, text: n.text };
  }


  // Text pasted from the clipboard (a PDF's text, e.g. from a Shortcut). Every non-empty line, and every wide gap
  // inside a line, becomes one item, which is how the PDF reader's items come out too.
  function tokenize(raw){
    var items = [], prev = '';
    String(raw || '').replace(/\r/g, '').split('\n').forEach(function(line){
      line.split(/\t| {2,}/).forEach(function(x){
        x = x.trim(); if(!x) return;
        var parts = [x], m;
        if((m = x.match(/^(LEG\s+\d+)\s*\u2022\s*(.*)$/i))){
          parts = [m[1], '\u2022'];
          var rest = m[2] || '', dm = rest.match(/^([A-Za-z]{3},\s*[A-Za-z]{3}\s+\d{1,2},\s*\d{4})\s*(.*)$/);
          if(dm){ parts.push(dm[1]); var px = dm[2].match(/(\d{1,3})\s+PAX\s*$/i); if(px) parts.push(px[1] + ' PAX'); }
          else if(rest) parts.push(rest);
        }
        else if((m = x.match(/^(Trip|Dates?|Aircraft):\s+(.+)$/))){
          parts = [m[1] + ':'];
          var am = m[1] === 'Aircraft' && m[2].match(/^(\S+)\s+\((.+)\)$/);
          if(am){ parts.push(am[1], '(' + am[2] + ')'); } else parts.push(m[2]);
        }
        else if(x === 'CREW PIC') parts = ['CREW', 'PIC'];
        else if(/^\d{1,2}:\d{2}[LZ](\s+\d{1,2}:\d{2}[LZ])+$/.test(x)) parts = x.split(/\s+/);
        else if(prev === 'Aircraft:' && (m = x.match(/^(\S+)\s+(\(.+\))$/))) parts = [m[1], m[2]];
        parts.forEach(function(p){ items.push(p); prev = p; });
      });
    });
    return items;
  }
  function extractText(raw){
    var items = tokenize(raw);
    var n = normalize(items, String(raw || ''));
    return { items: n.items, text: n.text };
  }

  // ---------- New trip sheet layout (Dec 2026) ----------
  // The sheet now has a leg summary table, "LEG n • Day, Mon D, YYYY" blocks, separate local / Z times and an
  // explicit ARRIVAL FBO block. Rather than teach every tool two layouts, convert the new one into the item list
  // the tools already read. Old sheets pass through untouched. Passport / DOB / emergency data is dropped here,
  // so none of it is ever stored on the device.
  var WK = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  function isNewLayout(items){
    var air = false, blk = false;
    var t = items.map(function(x){ return String(x).trim(); }).filter(function(x){ return x !== ''; });
    for(var i=0;i<t.length;i++){
      var s = t[i];
      if(s === 'Aircraft:') air = true;
      if(/^LEG\s+\d+$/i.test(s) && t[i+1] === '\u2022') blk = true;
      if(s === 'TAIL NUMBER:') return false;
    }
    return air && blk;
  }
  function hm(s){ var m = String(s).match(/^(\d{1,2}):(\d{2})/); return m ? (+m[1])*60 + (+m[2]) : null; }
  function offMin(localMin, zMin){ var d = ((localMin - zMin) % 1440 + 1440) % 1440; if(d > 14*60) d -= 1440; return d; }
  function stamp(ms, min){
    var d = new Date(ms), h = Math.floor(min/60) % 24, m = min % 60;
    return WK[d.getUTCDay()] + ' ' + pad(d.getUTCDate()) + '-' + MONTH_NAMES[d.getUTCMonth()] + '-' + d.getUTCFullYear() + ' ' + pad(h) + ':' + pad(m);
  }
  function convertNew(items){
    var t = items.map(function(x){ return String(x).trim(); }).filter(function(x){ return x !== ''; });
    var out = { items: [], text: '' };
    var tripNum = null, tail = null, model = null;
    for(var i=0;i<t.length;i++){
      if(t[i] === 'Trip:' && t[i+1]){ var m = t[i+1].match(/^([A-Z0-9]+)\b/); if(m) tripNum = m[1]; out.tripFull = t[i+1].replace(/^[A-Z0-9]+\s*\u00b7?\s*/,''); break; }
    }
    for(i=0;i<t.length;i++){
      if(t[i] === 'Aircraft:'){ tail = t[i+1] || null; if(t[i+2] && /^\(.+\)$/.test(t[i+2])) model = t[i+2].slice(1,-1); break; }
    }
    // Leg blocks
    var starts = [];
    for(i=0;i<t.length;i++){
      if(/^LEG\s+\d+$/i.test(t[i]) && t[i+1] === '•') starts.push(i);
    }
    var end = t.indexOf('PASSENGER MANIFEST'); if(end < 0) end = t.length;
    var legs = [], pic = null, sic = null;
    for(var k=0;k<starts.length;k++){
      var a = starts[k], b = (k+1 < starts.length) ? starts[k+1] : end, c = t.slice(a, Math.max(a+1, b));
      var num = +c[0].match(/(\d+)/)[1];
      var dm = (c[2] || '').match(/^[A-Za-z]{3},\s*([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4})$/);
      var pax = null, repo = false;
      for(var q=0;q<Math.min(c.length,8);q++){ var pm = c[q].match(/^(\d{1,3})\s+PAX$/i); if(pm) pax = +pm[1]; }
      for(q=0;q<c.length;q++){
        var pl = c[q].match(/^PASSENGERS\s*\u2022\s*(\d{1,3})$/i); if(pl && pax === null) pax = +pl[1];
        if(/REPOSITION|NO PASSENGERS/i.test(c[q])) repo = true;
      }
      if(pax === 0 && !repo) pax = null; // a 0 on a leg not marked REPOSITION just means nobody is assigned yet
      if(pax === null && repo) pax = 0; // only a reposition leg is known to carry nobody; otherwise the count is simply not on the sheet yet
      var tm = [], icao = [], names = [], z = [], nm = null, ete = null;
      for(q=3;q<c.length;q++){
        var s = c[q];
        if(/^\d{1,2}:\d{2}L$/.test(s)) tm.push(s);
        else if(/^\d{1,2}:\d{2}Z$/.test(s)) z.push(s);
        else if(/^[A-Z0-9]{4}$/.test(s) && icao.length < 2 && /^[A-Z]/.test(s)) icao.push(s);
        else if(/^[\d,]+\s+NM$/.test(s) && nm === null) nm = +s.match(/^([\d,]+)/)[1].replace(/,/g,'');
        else if(s === 'ETE' && ete === null && /^\d{1,2}:\d{2}$/.test(c[q+1] || '')) ete = c[q+1];
        if(s === 'DEPARTURE FBO' || s === 'ARRIVAL FBO') break;
      }
      if(ete === null){ // pasted text: the FLIGHT / ETE values print on the row below as two times
        for(q=3;q<c.length;q++){
          if(c[q] === 'ETE'){
            for(var w=q+1;w<Math.min(c.length,q+6);w++){
              if(/^\d{1,2}:\d{2}$/.test(c[w]) && /^\d{1,2}:\d{2}$/.test(c[w+1] || '')){ ete = c[w+1]; break; }
            }
            break;
          }
        }
      }
      // the first four timed items are dep L, dep Z, arr Z, arr L in print order
      var depL = tm[0], arrL = tm[1], depZ = z[0], arrZ = z[1];
      // airport names: the line after each ICAO code
      var idx = 0, ap = [];
      for(q=3;q<c.length && ap.length < 2;q++){
        if(c[q] === icao[ap.length] && (!ap.length || q > ap[0].q)){ ap.push({ code: c[q], name: c[q+1] || '', q: q }); }
      }
      if(ap.length === 2 && ap[1].q === ap[0].q + 1){ // pasted text: both codes share a row, names share the next one
        var nmz = [];
        for(q=ap[1].q+1;q<c.length && nmz.length<2;q++){
          if(/^[A-Z][A-Z0-9 .&'\/-]+$/.test(c[q]) && !/\bNM$|\bPAX$/.test(c[q]) && c[q] !== 'DEPARTURE FBO') nmz.push(c[q]);
        }
        ap[0].name = nmz[0] || ''; ap[1].name = nmz[1] || '';
      }
      if(!dm || ap.length < 2 || !depL || !arrL || !depZ || !arrZ) continue;
      var mon = MON.indexOf(dm[1].toLowerCase()); if(mon < 0) continue;
      var dayMs = Date.UTC(+dm[3], mon, +dm[2]);
      var dLm = hm(depL), dZm = hm(depZ), aLm = hm(arrL), aZm = hm(arrZ);
      var dOff = offMin(dLm, dZm), aOff = offMin(aLm, aZm);
      var depUtc = dayMs + (dLm - dOff) * 60000;
      var arrUtc = depUtc + (((aZm - dZm) % 1440 + 1440) % 1440) * 60000;
      var depZms = depUtc - (depUtc % 86400000), arrZms = arrUtc - (arrUtc % 86400000);
      // local calendar days: shift the UTC instant by the local offset
      var depLocDay = dayMs, arrLocMs = arrUtc + aOff * 60000, arrLocDay = arrLocMs - (arrLocMs % 86400000);
      // FBO / crew inside the block
      var fbo = null, fboEmail = null, fi = c.indexOf('ARRIVAL FBO');
      if(fi >= 0){
        var pasted = c[fi-1] === 'DEPARTURE FBO', nmsF = [], emF = [];
        for(q=fi+1;q<c.length && q<fi+16;q++){
          if(/^(DEPARTURE|ARRIVAL) SERVICES/.test(c[q]) || c[q] === 'CREW') break;
          if(EMAIL_RE.test(c[q])) { emF.push(c[q]); continue; }
          if(pasted){ if(!emF.length && !nmsF.stop && /^[A-Z][A-Z0-9 .&'-]+$/.test(c[q])) nmsF.push(c[q]); else nmsF.stop = true; continue; }
          if(!fbo && !/^\+?[\d\s()-]{7,}$/.test(c[q])) fbo = c[q];
          if(!fboEmail && EMAIL_RE.test(c[q])) fboEmail = c[q];
        }
        if(pasted){ fbo = nmsF[1] || null; fboEmail = emF.length > 1 ? emF[1] : null; }
        else { fboEmail = emF[0] || null; }
      }
      if(pic === null){
        for(q=0;q<c.length;q++){
          if(c[q] === 'PIC' && c[q+1] === 'SIC'){ // pasted text: both roles on one row, both names on the next
            var cn = []; for(var u=q+2;u<c.length && cn.length<2;u++){ if(/^[A-Za-z'.-]+(\s[A-Za-z'.-]+)*,\s*[A-Za-z'. -]+$/.test(c[u])) cn.push(c[u]); }
            pic = cn[0] || null; sic = cn[1] || null; break;
          }
          if(c[q] === 'PIC' && c[q+1]) pic = c[q+1];
          if(c[q] === 'SIC' && c[q+1]) sic = c[q+1];
        }
      }
      legs.push({ num: num, orig: ap[0], dest: ap[1], pax: pax, nm: nm, ete: ete,
        dep: stamp(depLocDay, dLm), arr: stamp(arrLocDay, aLm), depZ: stamp(depZms, dZm), arrZ: stamp(arrZms, aZm),
        fbo: fbo, fboEmail: fboEmail });
    }
    if(!legs.length) return null;
    var head = [];
    head.push('Cook Flight Operations', 'TRIP ' + (tripNum || '') + ': ' + (out.tripFull || ''));
    if(tail){ head.push(tail, 'TAIL NUMBER:'); }
    if(model){ head.push(model, 'AIRCRAFT MODEL:'); }
    if(pic) head.push('PIC', pic);
    if(sic) head.push('SIC', sic);
    var body = [];
    legs.forEach(function(l){
      body.push('LEG ' + l.num, l.orig.code + ' (' + l.orig.name + ')', l.dest.code + ' (' + l.dest.name + ')');
      body.push(l.pax === null ? 'TBD' : String(l.pax)); // reposition legs are 0; a leg with no count on the sheet stays TBD
      body.push(l.dep, l.arr, l.depZ, l.arrZ);
      if(l.nm !== null) body.push(String(l.nm));
      if(l.ete) body.push(l.ete);
      body.push(l.dest.code + ' ARRIVAL SERVICES');
      if(l.fbo) body.push(l.fbo);
      if(l.fboEmail) body.push(l.fboEmail);
    });
    out.items = head.concat(body);
    var txt = [];
    txt.push('TRIP ' + (tripNum || '') + ': ' + (out.tripFull || ''));
    if(tail) txt.push('TAIL NUMBER: ' + tail);
    if(model) txt.push('AIRCRAFT MODEL: ' + model);
    body.forEach(function(x){ txt.push(/^LEG\s+\d+$/.test(x) ? x + ' PAX' : x); });
    out.text = txt.join('\n') + '\n';
    return out;
  }
  // Public: hand it the raw items; get back items + text the tools' existing parsers understand.
  function normalize(items, text){
    if(isNewLayout(items)){
      var c = convertNew(items);
      if(c) return { items: c.items, text: c.text, converted: true };
    }
    return { items: items, text: text || items.join('\n'), converted: false };
  }

  // ---------- Summary parse (for the trip cards, the ETE flag and tool pre-fill) ----------
  function after(items, label){
    for(var i=0;i<items.length;i++){ if(items[i].trim() === label) return i; }
    return -1;
  }
  function crewName(items, role){
    for(var i=0;i<items.length;i++){
      if(items[i].trim() === role){
        for(var j=i+1;j<items.length && j<i+6;j++){ var s = items[j].trim(); if(s) return s; }
      }
    }
    return null;
  }
  function displayName(raw){
    if(!raw) return null;
    var parts = raw.split(',');
    var last = (parts[0] || '').trim();
    var first = ((parts[1] || '').trim().split(/\s+/)[0]) || '';
    return (first + ' ' + last).trim();
  }
  function parseSummary(items){
    var airportRe = /^([A-Z0-9]{3,4})\s*\(.+\)$/;
    var dtRe = /^[A-Za-z]{3}\s+(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{2}):(\d{2})$/;
    var legRe = /^LEG\s+\d+$/i;
    var eteRe = /^(\d{1,2}):(\d{2})$/;
    var out = { tripNum: null, tail: null, model: null, pic: null, sic: null, legs: [] };

    for(var a=0;a<items.length;a++){
      var m = items[a].trim().match(/^TRIP\s+([A-Z0-9]+)\s*:/i);
      if(m){ out.tripNum = m[1]; break; }
    }
    var ti = after(items, 'TAIL NUMBER:'); if(ti > 0) out.tail = (items[ti-1] || '').trim() || null;
    var mi = after(items, 'AIRCRAFT MODEL:'); if(mi > 0) out.model = (items[mi-1] || '').trim() || null;
    out.pic = displayName(crewName(items, 'PIC'));
    out.sic = displayName(crewName(items, 'SIC'));

    for(var i=0;i<items.length;i++){
      if(!legRe.test(items[i].trim())) continue;
      var orig = null, dest = null, pax = null, nm = null, ete = null;
      var dts = [];
      for(var j=i+1;j<items.length && j<i+250;j++){
        var s = items[j].trim();
        if(legRe.test(s)) break;
        if(!orig || !dest){
          var am = s.match(airportRe);
          if(am){ if(!orig) orig = am[1]; else dest = am[1]; continue; }
        }
        if(orig && dest){
          if(dts.length === 0 && pax === null){ var pm = s.match(/^(\d{1,2})$/); if(pm){ pax = parseInt(pm[1],10); continue; } }
          if(dts.length < 4){ var dm = s.match(dtRe); if(dm){ dts.push(dm); continue; } }
          if(dts.length >= 2){
            if(nm === null && /^\d{1,4}$/.test(s)){ nm = parseInt(s,10); continue; }
            if(ete === null){ var em = s.match(eteRe); if(em){ ete = parseInt(em[1],10)*60 + parseInt(em[2],10); break; } }
          }
        }
      }
      if(orig && dest && dts.length >= 2){
        var iso = function(dm){ return dm[3] + '-' + pad(MON.indexOf(dm[2].toLowerCase()) + 1) + '-' + pad(parseInt(dm[1],10)); };
        out.legs.push({
          orig: orig, dest: dest, pax: pax, nm: nm, eteMin: ete,
          depDate: iso(dts[0]), depLocal: dts[0][4] + dts[0][5],
          arrDate: iso(dts[1]), arrLocal: dts[1][4] + dts[1][5],
          depZ: dts[2] ? dts[2][4] + dts[2][5] : null,
          arrZ: dts[3] ? dts[3][4] + dts[3][5] : null
        });
      }
    }
    return out;
  }
  function pad(n){ return (n < 10 ? '0' : '') + n; }

  function dateLabel(iso){
    var p = iso.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1]-1, +p[2]));
    return DAY_NAMES[d.getUTCDay()] + ' ' + MONTH_NAMES[+p[1]-1] + ' ' + (+p[2]);
  }
  function routeOf(legs){
    if(!legs.length) return '';
    var r = [legs[0].orig];
    legs.forEach(function(l){ if(r[r.length-1] !== l.orig) r.push(l.orig); r.push(l.dest); });
    return r.join(' \u2192 ');
  }
  function eteText(min){
    if(min == null) return '';
    return Math.floor(min/60) + ':' + pad(min % 60);
  }

  // ---------- Import ----------
  async function importFile(file){
    var ex;
    try { ex = await extract(file); }
    catch(e){ return { error: 'read', message: 'Could not read that PDF.' }; }
    return importExtracted(ex);
  }
  function importText(raw){
    var ex;
    try { ex = extractText(raw); } catch(e){ return { error: 'read', message: 'Could not read that text.' }; }
    var r = importExtracted(ex);
    if(r.error === 'noLegs'){
      var t = String(raw||''), cut = t.search(/PASSPORT|PASSENGER MANIFEST|DOB|Date of Birth/i);
      if(cut > 0) t = t.slice(0, cut);
      t = t.replace(/\(\d{3}\)\s*\d{3}-\d{4}/g, '(phone)').replace(/\r?\n/g, ' \u00b6 ').replace(/\t/g, ' \u2192 ');
      r.message = 'No legs found in that text (' + String(raw||'').length + ' characters). Layout, with \u00b6 for line breaks: ' + t.slice(0, 1800);
    }
    return r;
  }
  function importExtracted(ex){
    var sum = parseSummary(ex.items);
    if(!sum.legs.length) return { error: 'noLegs', message: 'No legs found. Is this a Cook trip sheet?' };

    var s = load();
    var id = sum.tripNum || ('T' + Date.now());
    var first = sum.legs[0], last = sum.legs[sum.legs.length-1];
    var label = dateLabel(first.depDate);
    if(last.arrDate !== first.depDate) label += ' – ' + dateLabel(last.arrDate);
    var trip = {
      id: id, tripNum: sum.tripNum || '', tail: sum.tail || '', model: sum.model || '',
      pic: sum.pic || '', sic: sum.sic || '', legs: sum.legs,
      route: routeOf(sum.legs), dateLabel: label, savedAt: Date.now(),
      items: ex.items, text: ex.text
    };
    var idx = -1;
    s.trips.forEach(function(t, i){ if(t.id === id) idx = i; });
    var replaced = idx >= 0;
    if(replaced){ s.trips[idx] = trip; }
    else {
      if(s.trips.length >= MAX) return { error: 'full', message: 'You already have ' + MAX + ' trips. Remove one first.' };
      s.trips.push(trip);
    }
    s.active = id;
    if(!save(s)) return { error: 'storage', message: 'Could not save on this device (storage full or blocked).' };
    return { ok: true, trip: trip, replaced: replaced };
  }


  // ---------- Trips without a trip sheet ----------
  function createBlank(tail, iso){
    var s = load();
    if(s.trips.length >= MAX) return { error: 'full', message: 'You already have ' + MAX + ' trips. Remove one first.' };
    if(!iso){ var n = new Date(); iso = n.getFullYear() + '-' + pad(n.getMonth()+1) + '-' + pad(n.getDate()); }
    var trip = {
      id: 'B' + Date.now(), blank: true, tripNum: '', tail: tail || '', model: '', pic: '', sic: '',
      legs: [], route: '', dateLabel: dateLabel(iso), savedAt: Date.now(), items: [], text: ''
    };
    s.trips.push(trip); s.active = trip.id;
    if(!save(s)) return { error: 'storage', message: 'Could not save on this device (storage full or blocked).' };
    return { ok: true, trip: trip };
  }
  // Put a real trip sheet onto a blank trip. The trip keeps its id, so its saved work stays.
  async function attachSheet(id, file){
    var ex;
    try { ex = await extract(file); }
    catch(e){ return { error: 'read', message: 'Could not read that PDF.' }; }
    var sum = parseSummary(ex.items);
    if(!sum.legs.length) return { error: 'noLegs', message: 'No legs found. Is this a Cook trip sheet?' };
    var s = load(), t = null;
    s.trips.forEach(function(x){ if(x.id === id) t = x; });
    if(!t) return { error: 'gone', message: 'That trip no longer exists.' };
    if(sum.tripNum && s.trips.some(function(x){ return x.id !== id && x.tripNum === sum.tripNum; }))
      return { error: 'dup', message: 'Trip ' + sum.tripNum + ' is already imported as another trip.' };
    var first = sum.legs[0], last = sum.legs[sum.legs.length-1];
    var label = dateLabel(first.depDate);
    if(last.arrDate !== first.depDate) label += ' \u2013 ' + dateLabel(last.arrDate);
    t.blank = false; t.tripNum = sum.tripNum || ''; t.tail = sum.tail || t.tail; t.model = sum.model || '';
    t.pic = sum.pic || ''; t.sic = sum.sic || ''; t.legs = sum.legs; t.route = routeOf(sum.legs);
    t.dateLabel = label; t.items = ex.items; t.text = ex.text; t.savedAt = Date.now();
    if(!save(s)) return { error: 'storage', message: 'Could not save on this device (storage full or blocked).' };
    return { ok: true, trip: t };
  }

  // ---------- Per-trip saved work for the form-style tools ----------
  function serialize(sec){
    var clone = sec.cloneNode(true);
    var o = sec.querySelectorAll('input,select,textarea'), c = clone.querySelectorAll('input,select,textarea');
    for(var i=0;i<o.length;i++){
      var el = o[i], d = c[i];
      if(el.tagName === 'SELECT'){
        for(var k=0;k<d.options.length;k++){
          if(el.options[k].selected) d.options[k].setAttribute('selected',''); else d.options[k].removeAttribute('selected');
        }
      } else if(el.tagName === 'TEXTAREA'){ d.textContent = el.value; }
      else if(el.type === 'checkbox' || el.type === 'radio'){ if(el.checked) d.setAttribute('checked',''); else d.removeAttribute('checked'); }
      else if(el.type === 'file'){ /* skip */ }
      else d.setAttribute('value', el.value);
    }
    return clone.innerHTML;
  }
  // o: { sections(): [elements], getExtra(): obj, setExtra(obj), afterRestore() }
  function persist(tool, o){
    var t = active();
    var tid = t ? t.id : '_none';
    var key = 'crewhub_snap_' + tool + '_' + tid;
    function has(){ try { return localStorage.getItem(key) !== null; } catch(e){ return false; } }
    function save(){
      try {
        localStorage.setItem(key, JSON.stringify({ s: o.sections().map(serialize), x: o.getExtra ? o.getExtra() : {}, at: Date.now() }));
      } catch(e){}
    }
    function restore(){
      try {
        var snap = JSON.parse(localStorage.getItem(key));
        if(!snap) return false;
        var secs = o.sections();
        secs.forEach(function(sec, i){ if(snap.s[i] != null) sec.innerHTML = snap.s[i]; });
        if(o.setExtra) o.setExtra(snap.x || {});
        if(o.afterRestore) o.afterRestore();
        return true;
      } catch(e){ return false; }
    }
    function arm(){
      var tm = null;
      function sched(){ clearTimeout(tm); tm = setTimeout(save, 400); }
      ['input','change','click'].forEach(function(ev){ document.addEventListener(ev, sched, true); });
      window.addEventListener('pagehide', save);
      document.addEventListener('visibilitychange', function(){ if(document.visibilityState === 'hidden') save(); });
    }
    return { has: has, save: save, restore: restore, arm: arm, tripId: tid };
  }

  // ---------- Small trip switcher for the tools ----------
  var cssDone = false;
  function injectCss(){
    if(cssDone) return; cssDone = true;
    var st = document.createElement('style');
    st.textContent =
      '.hb{margin:0 0 16px;padding:12px 14px;border:1px solid var(--line,var(--panel-border,#2f3b49));border-radius:12px;background:var(--panel,#151d28);color:var(--text,#e6edf3);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}' +
      '.hb-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}' +
      '.hb-l{font-size:14px;font-weight:600;color:var(--text-dim,#8c9aa8)}' +
      '.hb select{flex:1 1 180px;min-width:0;min-height:44px;padding:0 10px;font-size:16px;border-radius:8px;border:1px solid var(--line,var(--panel-border,#2f3b49));background:var(--panel-raised,var(--bg,#0d1117));color:var(--text,#e6edf3)}' +
      '.hb button{min-height:44px;padding:0 16px;font-size:15px;font-weight:600;border-radius:8px;border:1px solid var(--amber,#ffb300);background:transparent;color:var(--amber,#ffb300)}' +
      '.hb button:active{opacity:.7}' +
      '.hb-msg{margin-top:8px;font-size:14px;color:var(--text-dim,#8c9aa8);line-height:1.4}' +
      '.hb-msg a{color:var(--amber,#ffb300)}';
    document.head.appendChild(st);
  }
  function esc(s){ return String(s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }

  // opts: { onSelect(trip) - after the person picks a trip, loadLabel, onLoad(trip), hint }
  function bar(mount, opts){
    opts = opts || {};
    injectCss();
    var el = (typeof mount === 'string') ? document.getElementById(mount) : mount;
    if(!el) return null;
    el.className = 'hb';
    function render(){
      var trips = list(), act = active();
      if(!trips.length){
        el.innerHTML = '<div class="hb-msg" style="margin:0">No trip yet. <a href="index.html">Import a trip sheet or start a trip on the Home screen</a> and it will show up here.</div>';
        return;
      }
      el.innerHTML =
        '<div class="hb-row"><span class="hb-l">Trip</span>' +
        '<select aria-label="Active trip">' + trips.map(function(t){
          return '<option value="' + esc(t.id) + '"' + (act && t.id === act.id ? ' selected' : '') + '>' +
            esc(t.dateLabel + (t.tail ? ' · ' + t.tail : '') + ' · ' + (t.route || 'no trip sheet')) + '</option>';
        }).join('') + '</select>' +
        (opts.onLoad ? '<button type="button">' + esc(opts.loadLabel || 'Load') + '</button>' : '') +
        '</div>' + (opts.hint ? '<div class="hb-msg">' + esc(opts.hint) + '</div>' : '');
      var sel = el.querySelector('select');
      sel.addEventListener('change', function(){
        setActive(sel.value);
        if(opts.onSelect) opts.onSelect(active());
      });
      var btn = el.querySelector('button');
      if(btn) btn.addEventListener('click', function(){ if(opts.onLoad) opts.onLoad(active()); });
    }
    render();
    window.addEventListener('hubtrips', render);
    window.addEventListener('storage', function(e){ if(e.key === KEY) render(); });
    return { refresh: render, setMessage: function(t){
      var m = el.querySelector('.hb-msg');
      if(!m){ m = document.createElement('div'); m.className = 'hb-msg'; el.appendChild(m); }
      m.textContent = t;
    } };
  }

  window.HubTrips = {
    MAX: MAX, list: list, active: active, setActive: setActive, remove: remove,
    importFile: importFile, importText: importText, extractText: extractText, normalize: normalize, createBlank: createBlank, attachSheet: attachSheet, persist: persist, parseSummary: parseSummary, bar: bar, eteText: eteText, dateLabel: dateLabel
  };
})();
