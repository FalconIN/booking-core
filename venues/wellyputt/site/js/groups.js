/* WellyPutt - Groups page. */
(function () {
  const WP = window.WP;
  const $ = (s) => document.querySelector(s);
  const P = WP.photos;

  $("#groupsHeroBg").style.backgroundImage = `url('${P.P4}')`;
  $("#gcBirthday").src = P.P2;
  $("#gcCompany").src = P.P1;
  $("#gcPrivate").src = P.P5;
  $("#seatImg").src = P.P5;

  $("#gEmail").href = "mailto:" + WP.brand.email;
  $("#gEmail").textContent = WP.brand.email;
  $("#gPhone").href = WP.brand.phoneHref;
  $("#gPhone").textContent = WP.brand.phone;

  // Group-relevant FAQ subset as hairline rows
  const picks = [
    { cat: "visiting", q: "Is there an age limit?" },
    { cat: "groups", q: "Do you do private sessions?" },
    { cat: "food", q: "Do you serve refreshments?" },
    { cat: "policies", q: "Cancellation Policy" },
  ];
  const find = (cat, q) => {
    const c = WP.faqCategories.find((x) => x.id === cat);
    return c && c.items.find((i) => i.q === q);
  };
  const h = WP.h;
  $("#groupFaq").replaceChildren(
    ...picks
      .map((p) => find(p.cat, p.q))
      .filter(Boolean)
      .map((it) =>
        h(
          "div",
          { class: "qa" },
          h("button", { class: "qa__q" }, document.createTextNode(it.q), h("span", { class: "pm", text: "+" })),
          h("div", { class: "qa__a" }, h("div", { class: "inner" }, h("p", { text: it.a })))
        )
      )
  );

  $("#groupFaq").querySelectorAll(".qa").forEach((row) => {
    const q = row.querySelector(".qa__q");
    const a = row.querySelector(".qa__a");
    q.addEventListener("click", () => {
      const open = row.classList.toggle("is-open");
      a.style.maxHeight = open ? a.scrollHeight + "px" : 0;
    });
  });

  WP.markReveals();
})();
