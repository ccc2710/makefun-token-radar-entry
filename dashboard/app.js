// Token Launch Radar — dashboard logic. Reads window.RADAR (written by
// main.ts from the same board as board.json), renders a sortable, filterable
// board and a detail view per protocol. No network, no framework.
(function () {
  var DATA = window.RADAR;
  if (!DATA) { document.getElementById("meta").textContent = "data.js missing"; return; }
  var allRows = DATA.rows.slice();
  var view = { sortKey: "rank", sortDir: 1, query: "", category: "", chain: "", tvlBand: "", watchlistOnly: false, selected: null };

  function el(id) { return document.getElementById(id); }
  function escapeHtml(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function shortMoney(v) {
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + v;
  }
  function fullMoney(v) { return "$" + Math.round(v).toLocaleString("en-US"); }
  function changeCell(v) {
    if (v === null || v === undefined) return '<span class="flat">—</span>';
    var cls = v > 0 ? "up" : v < 0 ? "down" : "flat";
    return '<span class="' + cls + '">' + (v > 0 ? "+" : "") + v.toFixed(1) + "%</span>";
  }

  // Header, methodology numbers, and the yardstick panel.
  el("asof").textContent = DATA.as_of;
  el("overall").textContent = "×" + DATA.overall_multiple.toFixed(3);
  el("meta").textContent = DATA.rows.length + " pre-token protocols · " + DATA.live_size + " watchlist · snapshot " + DATA.as_of;
  el("multiples").innerHTML = Object.keys(DATA.category_multiples)
    .sort(function (a, b) { return DATA.category_multiples[b] - DATA.category_multiples[a]; })
    .map(function (c) { return "<span>" + escapeHtml(c) + " <b>×" + DATA.category_multiples[c].toFixed(3) + "</b></span>"; })
    .join("");

  // Filter dropdowns.
  var categories = [...new Set(allRows.map(function (r) { return r.category || "—"; }))].sort();
  categories.forEach(function (c) { var o = document.createElement("option"); o.value = c; o.textContent = c; el("cat").appendChild(o); });
  var chains = [...new Set(allRows.flatMap(function (r) { return r.chains; }))].sort();
  chains.forEach(function (c) { var o = document.createElement("option"); o.value = c; o.textContent = c; el("chain").appendChild(o); });

  function matchesFilters(r) {
    var q = view.query.trim().toLowerCase();
    if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
    if (view.category && (r.category || "—") !== view.category) return false;
    if (view.chain && r.chains.indexOf(view.chain) < 0) return false;
    if (view.watchlistOnly && !r.on_watchlist) return false;
    if (view.tvlBand === "50" && r.tvl_usd < 50e6) return false;
    if (view.tvlBand === "20" && (r.tvl_usd < 20e6 || r.tvl_usd >= 50e6)) return false;
    if (view.tvlBand === "10" && (r.tvl_usd < 10e6 || r.tvl_usd >= 20e6)) return false;
    if (view.tvlBand === "5" && r.tvl_usd >= 10e6) return false;
    return true;
  }

  function sortedRows(list) {
    var key = view.sortKey;
    return list.slice().sort(function (a, b) {
      var av = a[key], bv = b[key];
      if (av === null || av === undefined) av = -Infinity;
      if (bv === null || bv === undefined) bv = -Infinity;
      var diff = (typeof av === "string" ? av.localeCompare(bv) : av - bv) || (a.rank - b.rank);
      return diff * view.sortDir;
    });
  }

  function rowHtml(r) {
    return '<tr data-slug="' + escapeHtml(r.slug) + '"' + (view.selected === r.slug ? ' class="sel"' : "") + ">" +
      '<td class="rank">' + r.rank + "</td>" +
      "<td><b>" + escapeHtml(r.name) + '</b> <span class="dim">' + escapeHtml(r.slug) + "</span></td>" +
      "<td>" + escapeHtml(r.category || "—") + "</td>" +
      '<td class="col-chains">' + escapeHtml(r.chains.slice(0, 2).join(", ")) + (r.chains.length > 2 ? " +" + (r.chains.length - 2) : "") + "</td>" +
      '<td class="num">' + shortMoney(r.tvl_usd) + "</td>" +
      '<td class="num">' + changeCell(r.change_7d) + "</td>" +
      '<td class="num"><b>' + shortMoney(r.implied_value_usd) + "</b></td>" +
      '<td class="col-wl">' + (r.on_watchlist ? '<span class="wl">● WATCHLIST</span>' : "") + "</td></tr>";
  }

  function drawBoard() {
    var list = sortedRows(allRows.filter(matchesFilters));
    el("count").textContent = list.length + " of " + allRows.length + " shown";
    el("rows").innerHTML = list.map(rowHtml).join("");
    document.querySelectorAll("#rows tr").forEach(function (tr) {
      tr.addEventListener("click", function () { showDetail(tr.getAttribute("data-slug")); });
    });
  }

  function showDetail(slug) {
    var r = allRows.find(function (x) { return x.slug === slug; });
    if (!r) return;
    view.selected = slug;
    var steps = r.farm_steps.map(function (s) { return "<li>" + escapeHtml(s) + "</li>"; }).join("");
    var drivers = r.drivers.map(function (d) { return escapeHtml(d); }).join("<br>");
    el("detailBody").innerHTML =
      "<h2>" + escapeHtml(r.name) + " <small>#" + r.rank + " · " + escapeHtml(r.slug) + "</small></h2>" +
      '<div class="sub">' + escapeHtml(r.category || "Uncategorized") + " · " + escapeHtml(r.chains.join(", ")) + (r.on_watchlist ? ' · <span class="wl">● on the watchlist</span>' : "") + "</div>" +
      '<div class="facts">' +
      "<div><span>TVL</span><b>" + fullMoney(r.tvl_usd) + "</b></div>" +
      "<div><span>7-day change</span><b>" + (r.change_7d === null ? "—" : (r.change_7d > 0 ? "+" : "") + r.change_7d.toFixed(1) + "%") + "</b></div>" +
      "<div><span>Age, no token</span><b>" + r.age_days + " days</b></div>" +
      "<div><span>Implied value</span><b>" + fullMoney(r.implied_value_usd) + "</b></div></div>" +
      '<div class="formula">' + fullMoney(r.tvl_usd) + " × " + r.multiple.toFixed(3) + " (multiple) × " +
      r.growth_factor.toFixed(3) + " (growth) × " + r.age_factor.toFixed(3) + " (age)<br>= <b>" + fullMoney(r.implied_value_usd) + "</b></div>" +
      '<div class="drivers"><b>Why #' + r.rank + ":</b><br>" + drivers + "</div>" +
      "<p><b>Farm plan</b> — about $" + r.est_cost_usd + " in gas, about " + r.est_minutes + " minutes of work.</p>" +
      "<ol>" + steps + "</ol>";
    el("detail").hidden = false;
    el("main").classList.add("with-detail");
    drawBoard();
  }

  function hideDetail() {
    view.selected = null;
    el("detail").hidden = true;
    el("main").classList.remove("with-detail");
    drawBoard();
  }

  el("close").addEventListener("click", hideDetail);

  document.querySelectorAll("#board thead th[data-k]").forEach(function (th) {
    th.addEventListener("click", function () {
      var k = th.getAttribute("data-k");
      if (view.sortKey === k) view.sortDir *= -1; else { view.sortKey = k; view.sortDir = 1; }
      drawBoard();
    });
  });
  el("q").addEventListener("input", function (e) { view.query = e.target.value; drawBoard(); });
  el("cat").addEventListener("change", function (e) { view.category = e.target.value; drawBoard(); });
  el("chain").addEventListener("change", function (e) { view.chain = e.target.value; drawBoard(); });
  el("tvl").addEventListener("change", function (e) { view.tvlBand = e.target.value; drawBoard(); });
  el("wl").addEventListener("change", function (e) { view.watchlistOnly = e.target.checked; drawBoard(); });

  // Hash state, so a view can be linked: #detail=<slug>, #cat=<name>, #chain=<name>, #wl=1, #q=<text>
  var hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get("cat")) { view.category = hash.get("cat"); el("cat").value = view.category; }
  if (hash.get("chain")) { view.chain = hash.get("chain"); el("chain").value = view.chain; }
  if (hash.get("wl")) { view.watchlistOnly = true; el("wl").checked = true; }
  if (hash.get("q")) { view.query = hash.get("q"); el("q").value = view.query; }
  drawBoard();
  if (hash.get("detail")) showDetail(hash.get("detail"));
})();
