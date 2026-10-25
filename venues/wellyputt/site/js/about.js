/* WellyPutt - About page: founder expand-to-panel (FLIP). Nodes are built
   with WP.h, never assembled as markup (tests/security/static-rules.test.js). */
(function () {
  const WP = window.WP;
  const $ = (s) => document.querySelector(s);
  const h = WP.h;
  const icon = WP.icon;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  $("#aboutHeroBg").style.backgroundImage = `url('${WP.photos.P2}')`;
  $("#icoTimber").replaceChildren(icon("leaf"));
  $("#icoCard").replaceChildren(icon("recycle"));
  $("#icoBalls").replaceChildren(icon("ball"));

  $("#founders").replaceChildren(
    ...WP.founders.map((f, i) =>
      h(
        "article",
        { class: "founder-card", "data-i": i, tabindex: "0", role: "button", "aria-label": `Read more about ${f.name}` },
        h("div", { class: "founder-card__photo" }, h("img", { src: f.photo, alt: f.name, loading: "lazy" })),
        h(
          "div",
          { class: "founder-card__body" },
          h("h3", { text: f.name }),
          h("p", { class: "role", text: f.title }),
          h("p", { text: f.blurb }),
          h("span", { class: "founder-card__more", text: "Read more →" })
        )
      )
    )
  );

  const overlay = $("#founderOverlay");
  const panel = $("#founderPanel");
  const body = $("#fpBody");
  const photo = $("#fpPhoto");
  let lastCard = null;

  function fill(f) {
    photo.src = f.photo;
    photo.alt = f.name;
    body.replaceChildren(h("h3", { text: f.name }), h("p", { class: "role", text: f.title }), ...f.bio.map((p) => h("p", { text: p })));
    panel.setAttribute("aria-label", f.name);
  }

  function open(i, card) {
    const f = WP.founders[i];
    lastCard = card;
    fill(f);
    overlay.classList.add("open");
    overlay.setAttribute("aria-hidden", "false");
    const W = Math.min(920, innerWidth * 0.92);
    const H = Math.min(560, innerHeight * 0.86);
    const left = (innerWidth - W) / 2;
    const top = (innerHeight - H) / 2;
    panel.style.width = W + "px";
    panel.style.height = H + "px";
    panel.style.left = left + "px";
    panel.style.top = top + "px";
    const r = card.getBoundingClientRect();
    if (reduce) {
      overlay.classList.add("show");
    } else {
      const dx = r.left - left;
      const dy = r.top - top;
      const sx = r.width / W;
      const sy = r.height / H;
      panel.style.transition = "none";
      panel.style.transform = `translate(${dx}px,${dy}px) scale(${sx},${sy})`;
      panel.getBoundingClientRect(); // commit the start state
      panel.style.transition = "transform 0.4s var(--ease)";
      panel.style.transform = "none";
      overlay.classList.add("show");
    }
    document.body.style.overflow = "hidden";
    setTimeout(() => panel.querySelector(".founder-panel__close").focus({ preventScroll: true }), reduce ? 0 : 80);
  }

  function close() {
    if (!overlay.classList.contains("open")) return;
    const finish = () => {
      overlay.classList.remove("open", "show");
      overlay.setAttribute("aria-hidden", "true");
      panel.style.transform = "";
      panel.style.transition = "";
      document.body.style.overflow = "";
      if (lastCard) lastCard.focus({ preventScroll: true });
    };
    if (reduce || !lastCard) { finish(); return; }
    const r = lastCard.getBoundingClientRect();
    const left = parseFloat(panel.style.left);
    const top = parseFloat(panel.style.top);
    const W = parseFloat(panel.style.width);
    const H = parseFloat(panel.style.height);
    const dx = r.left - left;
    const dy = r.top - top;
    const sx = r.width / W;
    const sy = r.height / H;
    overlay.classList.remove("show");
    panel.style.transition = "transform 0.35s var(--ease)";
    panel.style.transform = `translate(${dx}px,${dy}px) scale(${sx},${sy})`;
    let done = false;
    const onEnd = () => { if (done) return; done = true; panel.removeEventListener("transitionend", onEnd); finish(); };
    panel.addEventListener("transitionend", onEnd);
    setTimeout(onEnd, 450);
  }

  document.querySelectorAll(".founder-card").forEach((c) => {
    const i = +c.dataset.i;
    c.addEventListener("click", () => open(i, c));
    c.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(i, c); } });
  });
  overlay.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  document.addEventListener("keydown", (e) => {
    if (!overlay.classList.contains("open")) return;
    if (e.key === "Escape") { close(); return; }
    if (e.key === "Tab") {
      const f = panel.querySelectorAll("button, a[href], [tabindex]");
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus({ preventScroll: true }); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus({ preventScroll: true }); }
    }
  });

  WP.markReveals();
})();
