/* WellyPutt - Visit page. */
(function () {
  const WP = window.WP;
  const $ = (s) => document.querySelector(s);

  // Contact
  $("#vEmail").href = "mailto:" + WP.brand.email;
  $("#vEmail").textContent = WP.brand.email;
  $("#vPhone").href = WP.brand.phoneHref;
  $("#vPhone").textContent = WP.brand.phone;
  $("#dirBtn").href = WP.brand.maps;

  // Status pill
  const st = WP.status;
  const pill = $("#visitPill");
  pill.classList.add(st.open ? "is-open" : st.open === false ? "is-closed" : "");
  $("#visitPillText").textContent = st.text;

  // Today's weekday name in Auckland
  const todayName = new Intl.DateTimeFormat("en-US", { timeZone: "Pacific/Auckland", weekday: "long" }).format(new Date());

  const fmtHours = (h) => {
    if (!h) return "Closed";
    const lbl = (x) => { const ap = x >= 12 ? "pm" : "am"; let v = x % 12; if (!v) v = 12; return v + ap; };
    return `${lbl(h[0])} – ${lbl(h[1])}`;
  };

  const el = WP.h;
  function renderHours(which) {
    $("#hoursBody").replaceChildren(
      ...WP.hours.map((row) => {
        const hrs = which === "peak" ? row.peak : row.off;
        const closedPrivate = !hrs && which === "off" && (row.day === "Tuesday" || row.day === "Wednesday");
        const cell = closedPrivate
          ? [document.createTextNode("Closed "), el("span", { class: "muted", style: "font-size:0.8rem", text: "· private bookings only" })]
          : [document.createTextNode(fmtHours(hrs))];
        return el(
          "tr",
          { class: row.day === todayName ? "is-today" : null },
          el("td", { style: "color:var(--white);font-weight:500", text: row.day }),
          el("td", {}, cell)
        );
      })
    );
  }

  // Default tab = whichever applies today
  const applies = (function () {
    try {
      const md = new Intl.DateTimeFormat("en-US", { timeZone: "Pacific/Auckland", month: "2-digit", day: "2-digit" })
        .format(new Date()).replace(/(\d+)\/(\d+)/, "$1-$2");
      return (WP.peakRanges || []).some(([a, b]) => md >= a && md <= b) ? "peak" : "off";
    } catch (e) { return "off"; }
  })();

  function setTab(which) {
    document.querySelectorAll("#hoursTabs .tab").forEach((t) => t.classList.toggle("is-active", t.dataset.tab === which));
    renderHours(which);
  }
  document.querySelectorAll("#hoursTabs .tab").forEach((t) => t.addEventListener("click", () => setTab(t.dataset.tab)));
  setTab(applies);
})();
