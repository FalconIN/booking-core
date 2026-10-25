/* WellyPutt - Gift cards staged flow (mock). */
(function () {
  const WP = window.WP;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  $("#giftHero").src = WP.photos.P3;
  $("#previewLogo").src = WP.brand.logo;

  const OPTIONS = [
    { id: "r1", name: "1 round (1 adult)", amount: 24 },
    { id: "r2", name: "2 rounds (date night)", amount: 48 },
    { id: "fam", name: "Family Pass (2A+2K or 1A+3K)", amount: 66 },
    { id: "r4", name: "4 rounds (the crew)", amount: 96 },
    { id: "r5", name: "5 rounds", amount: 120 },
    { id: "custom", name: "Custom amount", amount: null },
  ];
  const state = { gift: null, amount: 0, who: null, deliver: "now", message: "" };
  const step = (n) => document.querySelector(`.gift-step[data-step="${n}"]`);

  // Render option cards
  const el = WP.h;
  $("#giftOptions").replaceChildren(
    ...OPTIONS.map((o) =>
      el(
        "button",
        { class: "gift-option", "data-opt": o.id },
        el("span", { class: "name", text: o.name }),
        el("span", { class: "amt", text: o.amount ? "$" + o.amount : "Your choice" })
      )
    )
  );

  function fmt(n) { return "$" + (Math.round(n * 100) / 100).toFixed(n % 1 ? 2 : 0); }

  function whoLabel() {
    return state.who === "send" ? "Send to " + ($("#rName").value || "a friend")
      : state.who === "print" ? "Send to me to print"
      : state.who === "self" ? "It's for me"
      : "Not chosen yet";
  }
  function deliverLabel() {
    return state.deliver === "now" ? "Send now" : ($("#dDate").value || "Chosen date");
  }

  function render() {
    const amt = state.amount || 0;
    $("#sumGift").textContent = state.gift || "Not chosen yet";
    $("#sumTotal").textContent = fmt(amt);
    $("#sumBarLabel").textContent = (state.gift ? state.gift : "Your gift") + " · " + fmt(amt);
    $("#previewAmt").textContent = fmt(amt);
    const gst = amt - amt / 1.15;
    $("#sumGst").textContent = amt ? `Includes GST of ${fmt(gst)} (15%)` : "Includes GST";
    $("#sumTo").textContent = state.who ? whoLabel() : "Not chosen yet";
    $("#previewTo").textContent = state.who === "send" && $("#rName").value ? "For " + $("#rName").value : "Gift card";
    $("#sumDeliver").textContent = deliverLabel();
    $("#previewMsg").textContent = state.message ? "“" + state.message + "”" : "";
  }

  function summaryText(n) {
    if (n === 1) return `${state.gift} · ${fmt(state.amount)}`;
    if (n === 2) return whoLabel();
    if (n === 3) return state.message ? `${deliverLabel()} · message added` : deliverLabel();
    return "";
  }

  function advance(n) {
    const cur = step(n);
    const sumEl = document.querySelector(`#sum${n}`);
    if (sumEl) sumEl.textContent = summaryText(n);
    cur.classList.remove("is-open");
    cur.classList.add("is-done");
    const next = step(n + 1);
    if (next) {
      next.classList.remove("hidden-step");
      next.classList.add("is-open");
      next.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function change(n) {
    const s = step(n);
    s.classList.remove("is-done");
    s.classList.add("is-open");
    s.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  // Step 1: options
  $$("#giftOptions .gift-option").forEach((b) =>
    b.addEventListener("click", () => {
      $$("#giftOptions .gift-option").forEach((x) => x.classList.remove("is-sel"));
      b.classList.add("is-sel");
      const opt = OPTIONS.find((o) => o.id === b.dataset.opt);
      state.gift = opt.name;
      if (opt.id === "custom") { $("#customWrap").classList.remove("hidden"); state.amount = parseInt($("#customAmt").value, 10) || 0; }
      else { $("#customWrap").classList.add("hidden"); state.amount = opt.amount; }
      $("#s1next").disabled = !(state.amount >= 18);
      render();
    })
  );
  $("#customAmt").addEventListener("input", (e) => {
    state.amount = parseInt(e.target.value, 10) || 0;
    $("#s1next").disabled = !(state.amount >= 18);
    render();
  });

  // Step 2: who
  $$('[data-who]').forEach((b) =>
    b.addEventListener("click", () => {
      $$('[data-who]').forEach((x) => x.classList.remove("is-sel"));
      b.classList.add("is-sel");
      state.who = b.dataset.who;
      $("#recipientFields").classList.toggle("hidden", state.who !== "send");
      $("#s2next").disabled = false;
      render();
    })
  );
  $("#rName").addEventListener("input", render);

  // Step 3: delivery + message
  $("#msg").addEventListener("input", (e) => {
    state.message = e.target.value;
    $("#msgCount").textContent = `(${e.target.value.length}/200)`;
    render();
  });
  $$('[data-deliver]').forEach((b) =>
    b.addEventListener("click", () => {
      $$('[data-deliver]').forEach((x) => x.classList.remove("is-sel"));
      b.classList.add("is-sel");
      state.deliver = b.dataset.deliver;
      $("#deliverDate").classList.toggle("hidden", state.deliver !== "later");
      render();
    })
  );
  $("#dDate").addEventListener("input", render);

  // Advance / change
  $$("[data-adv]").forEach((b) => b.addEventListener("click", () => advance(+b.dataset.adv)));
  $$("[data-change]").forEach((b) => b.addEventListener("click", () => change(+b.dataset.change)));

  // Pay (mock)
  $("#payBtn").addEventListener("click", () => {
    $("#giftDone").classList.remove("hidden");
    $("#payBtn").textContent = "Gift sent (mock)";
    $("#payBtn").disabled = true;
  });

  // Mobile summary bar toggle
  $("#sumBar").addEventListener("click", () => {
    const open = $("#giftSummary").classList.toggle("expanded");
    $("#sumBar").setAttribute("aria-expanded", open ? "true" : "false");
  });

  render();
})();
