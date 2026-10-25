/* WellyPutt - FAQ page. Nodes are built with WP.h, never assembled as
   markup (tests/security/static-rules.test.js). */
(function () {
  const WP = window.WP;
  const $ = (s) => document.querySelector(s);
  const h = WP.h;

  $("#faqPhone").textContent = WP.brand.phone;
  $("#faqPhone").href = WP.brand.phoneHref;
  $("#faqPhone2").textContent = WP.brand.phone;
  $("#faqPhone2").href = WP.brand.phoneHref;

  // Category chips (+ scorecard)
  const chips = $("#faqChips");
  const cats = WP.faqCategories.concat([{ id: "scorecard", label: "Scorecard Deals" }]);
  chips.replaceChildren(...cats.map((c) => h("a", { class: "faq-chip", href: `#${c.id}`, text: c.label })));

  // Category bodies
  const accordion = (c, it, i) =>
    h(
      "div",
      { class: "acc", id: `${c.id}-${i}` },
      h("button", { class: "acc__q" }, document.createTextNode(it.q), h("span", { class: "pm", text: "+" })),
      h("div", { class: "acc__a" }, h("div", { class: "inner" }, h("p", { text: it.a })))
    );

  $("#faqBody").replaceChildren(
    ...WP.faqCategories.map((c) =>
      h(
        "div",
        { class: "faq-cat", id: c.id },
        h("h2", { text: c.label }),
        h("div", { style: "margin-top:14px" }, c.items.map((it, i) => accordion(c, it, i)))
      )
    )
  );

  // Add a Get directions button inside the "Where are you located" answer
  const locAcc = Array.from(document.querySelectorAll("#faqBody .acc")).find((a) =>
    a.querySelector(".acc__q").textContent.startsWith("Where are you located")
  );
  if (locAcc) {
    locAcc
      .querySelector(".acc__a .inner")
      .append(
        h(
          "div",
          { style: "margin-top:14px" },
          h("a", { class: "btn btn--primary btn--sm", href: WP.brand.maps, target: "_blank", rel: "noopener", text: "Get directions" })
        )
      );
  }

  WP.initAccordions(document);

  // Scorecard deals: filter chips + card grid
  const filters = [
    { id: "all", label: "All" },
    { id: "food", label: "Food & drink" },
    { id: "activity", label: "Activities" },
    { id: "online", label: "Online only" },
  ];
  const filterBtns = filters.map((f, i) =>
    h("button", {
      class: `score-filter${i === 0 ? " is-active" : ""}`,
      "data-f": f.id,
      text: f.label,
      onclick: (e) => {
        filterBtns.forEach((x) => x.classList.remove("is-active"));
        e.currentTarget.classList.add("is-active");
        renderScore(f.id);
      },
    })
  );
  $("#scoreFilters").replaceChildren(...filterBtns);

  function renderScore(f) {
    $("#scoreGrid").replaceChildren(
      ...WP.partners
        .filter((p) => f === "all" || p.cat === f)
        .map((p) =>
          h(
            "div",
            { class: "score-card" },
            h("span", { class: "score-card__deal", text: p.deal }),
            h("span", { class: "score-card__venue", text: p.name }),
            h("span", { class: "score-card__loc", text: p.loc }),
            h("span", { class: "score-card__note", text: p.note })
          )
        )
    );
  }
  renderScore("all");

  // Active chip on scroll
  const sections = cats.map((c) => document.getElementById(c.id)).filter(Boolean);
  const chipEls = Array.from(chips.children);
  function setActive() {
    const y = window.scrollY + 160;
    let active = sections[0];
    sections.forEach((s) => { if (s.offsetTop <= y) active = s; });
    chipEls.forEach((ch) => ch.classList.toggle("is-active", ch.getAttribute("href") === "#" + active.id));
  }
  window.addEventListener("scroll", () => requestAnimationFrame(setActive), { passive: true });
  setActive();

  // Open a deep-linked accordion
  if (location.hash) {
    const t = document.querySelector(location.hash);
    if (t && t.classList.contains("acc")) t.querySelector(".acc__q").click();
  }
})();
