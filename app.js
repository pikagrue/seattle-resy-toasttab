(function () {
  const LS_USER_SPOTS = "seattle_resy_custom_spots_v1";
  const LS_VISITED    = "seattle_resy_visited_v1";
  const LS_CARDS      = "seattle_resy_cards_v1";
  const LS_USAGE      = "seattle_resy_usage_v1";

  const DEFAULT_CARDS = [
    { id: "amex-gold", name: "AmEx Gold", amount: 50, cadence: "semiannual", style: "gold" },
    { id: "amex-plat", name: "AmEx Platinum", amount: 100, cadence: "quarterly", style: "platinum" }
  ];

  let dataset = null;
  let customSpots = loadJson(LS_USER_SPOTS, []);
  let visitedMap = loadJson(LS_VISITED, {});
  let cards = loadJson(LS_CARDS, DEFAULT_CARDS);
  let usageLog = loadJson(LS_USAGE, []);

  let map = null;
  let markerLayer = null;
  let markersById = new Map();
  let focusedSpotId = null;

  let filters = {
    search: "",
    region: "all",
    cuisine: "all",
    toastStatus: "all",
    priceRange: "all",
    savedOnly: false,
    newOnly: false
  };

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2400);
  }

  function getMergedSpots() {
    const mapById = new Map();
    for (const r of dataset.restaurants) mapById.set(r.id, { ...r });
    for (const c of customSpots) mapById.set(c.id, { ...(mapById.get(c.id) || {}), ...c });
    return Array.from(mapById.values());
  }

  function getCurrentPeriodBounds(cadence, now = new Date()) {
    const y = now.getFullYear();
    const m = now.getMonth(); // 0..11
    let start, end, label;
    if (cadence === "monthly") {
      start = new Date(y, m, 1);
      end = new Date(y, m + 1, 0, 23, 59, 59);
      label = now.toLocaleString("en-US", { month: "short", year: "numeric" });
    } else if (cadence === "quarterly") {
      const q = Math.floor(m / 3);
      start = new Date(y, q * 3, 1);
      end = new Date(y, q * 3 + 3, 0, 23, 59, 59);
      label = `Q${q + 1} ${y}`;
    } else {
      const half = m < 6 ? 0 : 1;
      start = new Date(y, half * 6, 1);
      end = new Date(y, half * 6 + 6, 0, 23, 59, 59);
      label = half === 0 ? `H1 ${y} (Jan–Jun)` : `H2 ${y} (Jul–Dec)`;
    }
    const daysLeft = Math.max(0, Math.ceil((end - now) / 86400000));
    return { start, end, label, daysLeft };
  }

  function getCardStats(card) {
    const period = getCurrentPeriodBounds(card.cadence);
    const spent = usageLog
      .filter((u) => {
        if (u.cardId !== card.id) return false;
        const d = new Date(u.date + "T12:00:00");
        return d >= period.start && d <= period.end;
      })
      .reduce((acc, u) => acc + Number(u.amount || 0), 0);

    const remaining = Math.max(0, card.amount - spent);
    const pct = Math.min(100, (spent / card.amount) * 100);
    return { period, spent, remaining, pct };
  }

  function renderCreditBanner(spots) {
    let totalRemaining = 0;
    let soonestExpiring = null;
    for (const c of cards) {
      const st = getCardStats(c);
      totalRemaining += st.remaining;
      if (st.remaining > 0 && (!soonestExpiring || st.period.daysLeft < soonestExpiring.daysLeft)) {
        soonestExpiring = { card: c.name, remaining: st.remaining, daysLeft: st.period.daysLeft, label: st.period.label };
      }
    }

    const verifiedCount = spots.filter((s) => s.toastStatus === "verified").length;
    const newCount = spots.filter((s) => s.isNew).length;
    const savedCount = spots.filter((s) => s.inSavedSheet).length;

    const urgentCls = soonestExpiring && soonestExpiring.daysLeft <= 21 ? "urgent" : "";

    document.getElementById("creditBanner").innerHTML = `
      <div class="stat-card ${urgentCls}">
        <div class="stat-label">Remaining AmEx Resy Credits</div>
        <div class="stat-val ${totalRemaining > 0 ? "gold" : "green"}">$${totalRemaining.toFixed(0)}</div>
        <div class="stat-sub">${
          soonestExpiring
            ? `${soonestExpiring.card}: $${soonestExpiring.remaining.toFixed(0)} expires in ${soonestExpiring.daysLeft}d (${soonestExpiring.label})`
            : "All current-period credits used!"
        }</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">ToastTab Gift Card Verified</div>
        <div class="stat-val green">${verifiedCount}</div>
        <div class="stat-sub">Direct ToastTab eGift links ready to trigger Resy credits</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Tracked Resy Venues</div>
        <div class="stat-val">${spots.length}</div>
        <div class="stat-sub">${savedCount} shortlist · ${spots.filter((s) => s.region === "Eastside").length} Eastside</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">New on Resy (Latest Scan)</div>
        <div class="stat-val red">${newCount}</div>
        <div class="stat-sub">Run scanner to refresh Seattle &amp; Bellevue/Redmond</div>
      </div>`;
  }

  function initMap() {
    map = L.map("map", { zoomControl: true }).setView([47.62, -122.24], 11);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19
    }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);
  }

  function pinColor(spot) {
    if (spot.toastStatus === "verified") return "#22c55e";
    if (spot.inSavedSheet) return "#eab308";
    if (spot.isNew) return "#ef4444";
    return "#38bdf8";
  }

  function populateCuisineFilter(spots) {
    const sel = document.getElementById("cuisineSelect");
    const prev = sel.value;
    const cuisines = Array.from(new Set(spots.map((s) => s.cuisine).filter(Boolean))).sort();
    sel.innerHTML = `<option value="all">All Cuisines</option>`;
    cuisines.forEach((c) => sel.append(new Option(c, c)));
    if (cuisines.includes(prev)) sel.value = prev;
  }

  function matchesRegionFilter(spot, regionVal) {
    if (regionVal === "all") return true;
    if (regionVal.startsWith("city:")) {
      const targetCity = regionVal.slice(5);
      return (spot.city || spot.region) === targetCity;
    }
    return spot.region === regionVal;
  }

  function getFilteredSpots(spots) {
    return spots.filter((s) => {
      if (!matchesRegionFilter(s, filters.region)) return false;
      if (filters.cuisine !== "all" && s.cuisine !== filters.cuisine) return false;
      if (filters.toastStatus !== "all" && s.toastStatus !== filters.toastStatus) return false;
      if (filters.priceRange !== "all") {
        const pp = Number(s.estDinnerPerPerson || 50);
        if (filters.priceRange === "under50" && pp > 50) return false;
        if (filters.priceRange === "50to95" && (pp <= 50 || pp > 95)) return false;
        if (filters.priceRange === "over95" && pp <= 95) return false;
      }
      if (filters.savedOnly && !s.inSavedSheet) return false;
      if (filters.newOnly && !s.isNew) return false;
      if (filters.search) {
        const hay = `${s.name} ${s.neighborhood} ${s.cuisine} ${s.notes || ""}`.toLowerCase();
        if (!hay.includes(filters.search.toLowerCase())) return false;
      }
      return true;
    }).sort((a, b) => {
      const rank = (x) => (x.toastStatus === "verified" ? 0 : x.inSavedSheet ? 1 : x.isNew ? 2 : 3);
      return rank(a) - rank(b) || a.name.localeCompare(b.name);
    });
  }

  function toastBadgeHtml(spot) {
    if (spot.toastStatus === "verified") return `<span class="badge b-toast">✓ ToastTab eGift</span>`;
    if (spot.toastStatus === "toast_pos") return `<span class="badge b-pos">Toast POS (Check GC)</span>`;
    if (spot.toastStatus === "non_toast") return `<span class="badge b-neutral">Non-Toast (${spot.giftCardProvider || "Other"})</span>`;
    return `<span class="badge b-neutral">GC Unchecked</span>`;
  }

  function renderMapAndList(allSpots) {
    const spots = getFilteredSpots(allSpots);
    document.getElementById("resultCountLabel").textContent = `${spots.length} restaurant${spots.length === 1 ? "" : "s"}`;

    markerLayer.clearLayers();
    markersById.clear();

    for (const s of spots) {
      if (typeof s.lat === "number" && typeof s.lng === "number") {
        const color = pinColor(s);
        const marker = L.circleMarker([s.lat, s.lng], {
          radius: s.toastStatus === "verified" ? 9 : 7,
          fillColor: color,
          color: "#0f1114",
          weight: 2,
          opacity: 1,
          fillOpacity: 0.92
        });

        const gcLine = s.toastGiftCardUrl
          ? `<div style="margin-top:6px"><a href="${s.toastGiftCardUrl}" target="_blank" rel="noopener" style="color:#16a34a;font-weight:700">Open ToastTab eGift Card →</a></div>`
          : "";
        const priceLine = s.estDinnerPerPerson
          ? `<div style="margin-top:4px;font-size:12px;color:#334155"><strong>${s.priceTier || "$$"}</strong> · Est. $${s.estDinnerPerPerson}/pp ($${s.estDinnerForTwo} for 2)</div>`
          : "";
        marker.bindPopup(`
          <div style="font-family:Inter,sans-serif;min-width:205px;color:#111">
            <strong>${s.name}</strong><br/>
            <span style="font-size:12px;color:#555">${s.neighborhood} · ${s.cuisine}</span>
            ${priceLine}
            ${gcLine}
            <div style="margin-top:6px;font-size:12px">
              ${s.resyUrl ? `<a href="${s.resyUrl}" target="_blank" rel="noopener">Resy</a>` : ""}
              ${s.mapsUrl ? ` · <a href="${s.mapsUrl}" target="_blank" rel="noopener">Google Maps</a>` : ""}
            </div>
          </div>
        `);
        marker.addTo(markerLayer);
        markersById.set(s.id, marker);
      }
    }

    const listEl = document.getElementById("restaurantList");
    listEl.innerHTML = spots
      .map((s) => {
        const visited = Boolean(visitedMap[s.id]);
        return `
        <article class="spot-card ${focusedSpotId === s.id ? "focused" : ""}" data-spot-id="${s.id}">
          <div class="spot-top">
            <div>
              <div class="spot-title">${s.name}</div>
              <div class="spot-meta">${s.neighborhood} (${s.region}) · ${s.cuisine}</div>
            </div>
            <button class="btn btn-secondary btn-sm visit-toggle" data-visit-id="${s.id}" type="button">
              ${visited ? "✓ Visited" : "Mark Visited"}
            </button>
          </div>
          <div class="badges">
            ${toastBadgeHtml(s)}
            ${s.estDinnerPerPerson ? `<span class="badge b-price">${s.priceTier || "$$"} · ~$${s.estDinnerPerPerson}/pp ($${s.estDinnerForTwo}/2p)</span>` : ""}
            ${s.inSavedSheet ? `<span class="badge b-saved">★ Shortlist</span>` : ""}
            ${s.isNew ? `<span class="badge b-new">✦ New</span>` : ""}
            ${visited ? `<span class="badge b-visited">Visited</span>` : ""}
          </div>
          ${s.notes ? `<div class="spot-notes">${s.notes}</div>` : ""}
          <div class="spot-links">
            ${s.toastGiftCardUrl ? `<a class="btn btn-toast btn-sm" href="${s.toastGiftCardUrl}" target="_blank" rel="noopener">Buy ToastTab eGift ↗</a>` : ""}
            ${s.resyUrl ? `<a class="btn btn-secondary btn-sm" href="${s.resyUrl}" target="_blank" rel="noopener">Resy</a>` : ""}
            ${s.mapsUrl ? `<a class="btn btn-secondary btn-sm" href="${s.mapsUrl}" target="_blank" rel="noopener">Maps</a>` : ""}
            ${s.websiteUrl ? `<a class="btn btn-secondary btn-sm" href="${s.websiteUrl}" target="_blank" rel="noopener">Site</a>` : ""}
            <button class="btn btn-secondary btn-sm quick-log-btn" data-spot-name="${s.name.replace(/"/g, "&quot;")}" type="button">Log Credit</button>
          </div>
        </article>`;
      })
      .join("");

    listEl.querySelectorAll(".spot-card").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("a, button")) return;
        const id = card.dataset.spotId;
        focusedSpotId = id;
        const marker = markersById.get(id);
        if (marker) {
          map.setView(marker.getLatLng(), 14, { animate: true });
          marker.openPopup();
        }
        listEl.querySelectorAll(".spot-card").forEach((c) => c.classList.toggle("focused", c.dataset.spotId === id));
      });
    });

    listEl.querySelectorAll(".visit-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.visitId;
        visitedMap[id] = !visitedMap[id];
        saveJson(LS_VISITED, visitedMap);
        renderAll();
      });
    });

    listEl.querySelectorAll(".quick-log-btn").forEach((btn) => {
      btn.addEventListener("click", () => openUsageModal(btn.dataset.spotName));
    });
  }

  function renderCreditsTab() {
    const grid = document.getElementById("cardsGrid");
    grid.innerHTML = cards
      .map((c) => {
        const st = getCardStats(c);
        return `
        <div class="amex-card ${c.style || ""}">
          <div class="amex-head">
            <div class="amex-name">${c.name}</div>
            <div class="amex-cadence">${st.period.label}</div>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${st.pct}%"></div>
          </div>
          <div class="amex-nums">
            <span>Used: <strong>$${st.spent.toFixed(0)}</strong> / $${c.amount}</span>
            <span style="color:${st.remaining > 0 ? "var(--gold)" : "var(--toast)"}">Left: <strong>$${st.remaining.toFixed(0)}</strong></span>
          </div>
          <div class="amex-foot">
            <span>${st.period.daysLeft} days left in period</span>
            <button class="btn btn-secondary btn-sm remove-card-btn" data-card-id="${c.id}" type="button">Remove</button>
          </div>
        </div>`;
      })
      .join("");

    grid.querySelectorAll(".remove-card-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        cards = cards.filter((c) => c.id !== btn.dataset.cardId);
        saveJson(LS_CARDS, cards);
        renderAll();
      });
    });

    const tbody = document.getElementById("usageLogBody");
    if (!usageLog.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="color:var(--muted);text-align:center;padding:22px">No Resy credit transactions logged yet. Click "+ Log Credit Used" to add one.</td></tr>`;
    } else {
      const sorted = [...usageLog].sort((a, b) => b.date.localeCompare(a.date));
      tbody.innerHTML = sorted
        .map((u) => {
          const cardName = cards.find((c) => c.id === u.cardId)?.name || u.cardId;
          return `
          <tr>
            <td class="num" style="text-align:left">${u.date}</td>
            <td><strong>${cardName}</strong></td>
            <td>${u.restaurant}</td>
            <td><span class="badge ${u.method.includes("Toast") ? "b-toast" : "b-neutral"}">${u.method}</span></td>
            <td class="num">$${Number(u.amount).toFixed(2)}</td>
            <td style="color:var(--muted)">${u.notes || ""}</td>
            <td class="num"><button class="btn btn-secondary btn-sm del-usage-btn" data-uid="${u.id}" type="button">✕</button></td>
          </tr>`;
        })
        .join("");

      tbody.querySelectorAll(".del-usage-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          usageLog = usageLog.filter((u) => u.id !== btn.dataset.uid);
          saveJson(LS_USAGE, usageLog);
          renderAll();
        });
      });
    }
  }

  function renderChangelog() {
    const list = document.getElementById("scanHistoryList");
    const items = dataset.scanHistory || [];
    list.innerHTML = items
      .map(
        (h) => `
      <div class="history-item">
        <div class="history-date">${h.date} · ${h.added.length} added · ${h.removed.length} removed</div>
        <div class="spot-notes">${h.notes || ""}</div>
        ${h.added.length ? `<div class="badges" style="margin-top:8px">${h.added.map((n) => `<span class="badge b-new">+ ${n}</span>`).join("")}</div>` : ""}
        ${h.removed.length ? `<div class="badges" style="margin-top:6px">${h.removed.map((n) => `<span class="badge b-neutral">- ${n}</span>`).join("")}</div>` : ""}
      </div>`
      )
      .join("");
  }

  function openUsageModal(prefillRestaurant = "") {
    const sel = document.getElementById("useCard");
    sel.innerHTML = "";
    cards.forEach((c) => sel.append(new Option(`${c.name} ($${c.amount})`, c.id)));
    document.getElementById("useDate").value = new Date().toISOString().slice(0, 10);
    document.getElementById("useRestaurant").value = prefillRestaurant;

    const dl = document.getElementById("restaurantNameOptions");
    dl.innerHTML = getMergedSpots().map((s) => `<option value="${s.name.replace(/"/g, "&quot;")}"></option>`).join("");

    document.getElementById("usageModal").classList.remove("hidden");
  }

  function renderOptimizer(allSpots) {
    const credit = Number(document.getElementById("optCardPreset").value) || 100;
    const mode = document.getElementById("optPartySize").value;
    const region = document.getElementById("optRegion").value;
    const toastOnly = document.getElementById("optToastOnly").checked;

    let spots = allSpots.filter((s) => {
      if (!matchesRegionFilter(s, region)) return false;
      if (toastOnly && s.toastStatus !== "verified") return false;
      if (mode === "stack" && s.toastStatus !== "verified") return false;
      return true;
    });

    const scored = spots.map((s) => {
      const pp = Number(s.estDinnerPerPerson || 50);
      const p2 = Number(s.estDinnerForTwo || pp * 2);
      const bill = mode === "1" ? pp : p2;
      const coveredDollars = Math.min(credit, bill);
      const coveragePct = bill > 0 ? Math.min(100, (credit / bill) * 100) : 0;
      const oop = Math.max(0, bill - credit);
      const wasted = Math.max(0, credit - bill);
      const stackCycles = Math.ceil(p2 / credit);

      let strategy = "";
      if (mode === "stack") {
        strategy = stackCycles <= 1
          ? `1× $${credit} ToastTab eGift covers full dinner for 2`
          : `Buy ${stackCycles}× $${credit} ToastTab eGifts across periods for free dinner for 2`;
      } else if (oop === 0 && wasted <= 10) {
        strategy = `Sweet spot: ~$0 out-of-pocket, nearly 100% credit utilized`;
      } else if (oop === 0) {
        strategy = s.toastStatus === "verified"
          ? `Free meal! Or bank exact $${credit} via ToastTab eGift`
          : `Free meal (~$${wasted} credit leftover for drinks/dessert)`;
      } else if (coveragePct >= 75) {
        strategy = `High value: ${coveragePct.toFixed(0)}% covered (~$${oop} out-of-pocket)`;
      } else if (s.toastStatus === "verified") {
        strategy = `Splurge spot: stack ${stackCycles}× $${credit} ToastTab eGifts first`;
      } else {
        strategy = `Splurge dine-in (~${coveragePct.toFixed(0)}% discount)`;
      }

      // Score favors high utilization + low out-of-pocket + ToastTab flexibility
      const utilization = coveredDollars / credit;
      const fitScore = (utilization * 50) + (coveragePct * 0.4) - (wasted * 0.35) + (s.toastStatus === "verified" ? 12 : 0);
      return { ...s, bill, coveragePct, oop, wasted, strategy, fitScore };
    }).sort((a, b) => b.fitScore - a.fitScore);

    const bestFree = scored.find((x) => x.oop <= 10);
    const bestToast = scored.find((x) => x.toastStatus === "verified");
    const bestSplurge = [...allSpots]
      .filter((s) => s.toastStatus === "verified" && Number(s.estDinnerForTwo || 0) >= 150)
      .sort((a, b) => Number(b.estDinnerForTwo) - Number(a.estDinnerForTwo))[0];

    document.getElementById("optimizerSummary").innerHTML = `
      <div class="opt-callout">
        <strong>Top Sweet-Spot Pick ($${credit} ${mode === "1" ? "Solo" : mode === "2" ? "for 2" : "eGift Stack"})</strong>
        <span>${bestFree ? `${bestFree.name} (~$${bestFree.bill} est., $${bestFree.oop} OOP)` : (scored[0] ? `${scored[0].name} (${scored[0].coveragePct.toFixed(0)}% covered)` : "No matches")}</span>
      </div>
      <div class="opt-callout">
        <strong>Best Zero-Waste ToastTab eGift Pick</strong>
        <span>${bestToast ? `${bestToast.name} — buy exact $${credit} eGift before period reset` : "Enable all statuses to see spots"}</span>
      </div>
      <div class="opt-callout">
        <strong>Best Splurge to Bank Credits Toward</strong>
        <span>${bestSplurge ? `${bestSplurge.name} (~$${bestSplurge.estDinnerForTwo} for 2 · ToastTab Verified)` : "The Butcher's Table / IL Nido"}</span>
      </div>`;

    document.getElementById("optimizerTableBody").innerHTML = scored
      .map((s) => `
      <tr>
        <td>
          <strong>${s.name}</strong>
          <div style="margin-top:3px">${toastBadgeHtml(s)}</div>
        </td>
        <td>${s.neighborhood} · <span style="color:var(--muted)">${s.cuisine}</span></td>
        <td><span class="badge b-price">${s.priceTier || "$$"}</span></td>
        <td class="num">~$${s.bill}</td>
        <td class="num" style="color:${s.coveragePct >= 85 ? "var(--toast)" : "var(--gold)"}"><strong>${s.coveragePct.toFixed(0)}%</strong></td>
        <td class="num"><strong>$${s.oop}</strong></td>
        <td style="font-size:0.8rem;color:var(--muted)">${s.strategy}</td>
        <td>
          ${s.toastGiftCardUrl
            ? `<a class="btn btn-toast btn-sm" href="${s.toastGiftCardUrl}" target="_blank" rel="noopener">eGift ↗</a>`
            : (s.resyUrl ? `<a class="btn btn-secondary btn-sm" href="${s.resyUrl}" target="_blank" rel="noopener">Resy ↗</a>` : "")}
        </td>
      </tr>`)
      .join("");
  }

  function renderAll() {
    const spots = getMergedSpots();
    populateCuisineFilter(spots);
    renderCreditBanner(spots);
    renderMapAndList(spots);
    renderOptimizer(spots);
    renderCreditsTab();
    renderChangelog();
    document.getElementById("lastScanLabel").textContent = dataset.meta.lastScan || "—";
  }

  function bindEvents() {
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
        btn.classList.add("active");
        document.getElementById("tab-" + btn.dataset.tab).classList.add("active");
        if (btn.dataset.tab === "map" && map) setTimeout(() => map.invalidateSize(), 60);
      });
    });

    document.getElementById("searchInput").addEventListener("input", (e) => {
      filters.search = e.target.value;
      renderMapAndList(getMergedSpots());
    });
    document.getElementById("regionSelect").addEventListener("change", (e) => {
      filters.region = e.target.value;
      renderMapAndList(getMergedSpots());
    });
    document.getElementById("cuisineSelect").addEventListener("change", (e) => {
      filters.cuisine = e.target.value;
      renderMapAndList(getMergedSpots());
    });
    document.getElementById("toastFilterSelect").addEventListener("change", (e) => {
      filters.toastStatus = e.target.value;
      renderMapAndList(getMergedSpots());
    });
    document.getElementById("priceFilterSelect").addEventListener("change", (e) => {
      filters.priceRange = e.target.value;
      renderMapAndList(getMergedSpots());
    });
    document.getElementById("mapThemeToggle").addEventListener("click", (e) => {
      const mapEl = document.getElementById("map");
      const isDark = mapEl.classList.toggle("dark-tiles");
      e.target.textContent = isDark ? "Light Map" : "Dark Map";
    });
    ["optCardPreset", "optPartySize", "optRegion", "optToastOnly"].forEach((id) => {
      document.getElementById(id).addEventListener("change", () => renderOptimizer(getMergedSpots()));
    });
    document.getElementById("savedOnlyToggle").addEventListener("change", (e) => {
      filters.savedOnly = e.target.checked;
      renderMapAndList(getMergedSpots());
    });
    document.getElementById("newOnlyToggle").addEventListener("change", (e) => {
      filters.newOnly = e.target.checked;
      renderMapAndList(getMergedSpots());
    });

    // Modals
    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => document.getElementById(btn.dataset.close).classList.add("hidden"));
    });

    document.getElementById("addRestaurantBtn").addEventListener("click", () => {
      document.getElementById("addSpotModal").classList.remove("hidden");
    });

    document.getElementById("addSpotForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const name = document.getElementById("spName").value.trim();
      const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const region = document.getElementById("spRegion").value;
      customSpots.push({
        id,
        name,
        cuisine: document.getElementById("spCuisine").value.trim(),
        neighborhood: document.getElementById("spNeighborhood").value.trim(),
        region,
        lat: region === "Eastside" ? 47.6101 : 47.6145,
        lng: region === "Eastside" ? -122.2015 : -122.3351,
        inSavedSheet: true,
        isNew: true,
        firstSeen: new Date().toISOString().slice(0, 10),
        resyUrl: document.getElementById("spResy").value.trim(),
        websiteUrl: document.getElementById("spWebsite").value.trim(),
        mapsUrl: `https://maps.google.com/?q=${encodeURIComponent(name + " Seattle WA")}`,
        toastStatus: document.getElementById("spToastStatus").value,
        toastGiftCardUrl: document.getElementById("spToastUrl").value.trim(),
        giftCardProvider: document.getElementById("spToastStatus").value === "verified" ? "ToastTab" : "Manual",
        notes: "Added manually in browser."
      });
      saveJson(LS_USER_SPOTS, customSpots);
      document.getElementById("addSpotModal").classList.add("hidden");
      e.target.reset();
      renderAll();
      showToast(`Saved ${name}!`);
    });

    document.getElementById("addCardBtn").addEventListener("click", () => {
      document.getElementById("cardModal").classList.remove("hidden");
    });

    document.getElementById("cardPreset").addEventListener("change", (e) => {
      const presets = {
        gold: { name: "AmEx Gold", amount: 50, cadence: "semiannual" },
        plat: { name: "AmEx Platinum", amount: 100, cadence: "quarterly" },
        delta_reserve: { name: "Delta SkyMiles Reserve", amount: 20, cadence: "monthly" },
        delta_plat: { name: "Delta SkyMiles Platinum", amount: 10, cadence: "monthly" },
        custom: { name: "", amount: 50, cadence: "quarterly" }
      };
      const p = presets[e.target.value];
      if (!p) return;
      document.getElementById("cardName").value = p.name;
      document.getElementById("cardAmount").value = p.amount;
      document.getElementById("cardCadence").value = p.cadence;
    });

    document.getElementById("cardForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const preset = document.getElementById("cardPreset").value;
      const name = document.getElementById("cardName").value.trim();
      cards.push({
        id: "card-" + Date.now(),
        name,
        amount: Number(document.getElementById("cardAmount").value),
        cadence: document.getElementById("cardCadence").value,
        style: preset === "plat" ? "platinum" : preset.startsWith("delta") ? "delta" : "gold"
      });
      saveJson(LS_CARDS, cards);
      document.getElementById("cardModal").classList.add("hidden");
      renderAll();
      showToast(`Added ${name} to tracker!`);
    });

    document.getElementById("logUsageBtn").addEventListener("click", () => openUsageModal(""));

    document.getElementById("usageForm").addEventListener("submit", (e) => {
      e.preventDefault();
      usageLog.push({
        id: "use-" + Date.now(),
        cardId: document.getElementById("useCard").value,
        date: document.getElementById("useDate").value,
        restaurant: document.getElementById("useRestaurant").value.trim(),
        method: document.getElementById("useMethod").value,
        amount: Number(document.getElementById("useAmount").value),
        notes: document.getElementById("useNotes").value.trim()
      });
      saveJson(LS_USAGE, usageLog);
      document.getElementById("usageModal").classList.add("hidden");
      renderAll();
      showToast("Logged Resy credit usage!");
    });

    document.getElementById("exportStateBtn").addEventListener("click", () => {
      const payload = JSON.stringify({ cards, usageLog, visitedMap, customSpots }, null, 2);
      const blob = new Blob([payload], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `seattle-resy-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
  }

  async function init() {
    try {
      const resp = await fetch("./data/restaurants.json?v=4", { cache: "no-store" });
      if (resp.ok) dataset = await resp.json();
    } catch {
      // file:// fallback
    }
    if (!dataset && window.__SEATTLE_RESY_DATA__) {
      dataset = window.__SEATTLE_RESY_DATA__;
    }
    if (!dataset) {
      document.body.innerHTML = "<p style='padding:24px;color:#ef4444'>Could not load data/restaurants.json or data/restaurants.js.</p>";
      return;
    }

    initMap();
    bindEvents();
    renderAll();
  }

  init();
})();
