/* WellyPutt - home page. Builds every node with WP.h / WP.icon: no markup
   is ever assembled from data (tests/security/static-rules.test.js). */
(function () {
  const WP = window.WP;
  const $ = (s) => document.querySelector(s);
  const h = WP.h;
  const icon = WP.icon;
  const P = WP.photos;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Hero + section images
  $("#heroImg").src = P.P4;
  $("#groupsImg").src = P.seat;

  // Sustainability icons
  $("#icoTimber").replaceChildren(icon("leaf"));
  $("#icoCard").replaceChildren(icon("recycle"));
  $("#icoBalls").replaceChildren(icon("ball"));

  /* ---------------- Take the tour ---------------- */
  const holes = WP.holes;
  const tagFor = (roomId) => (WP.rooms.find((r) => r.id === roomId) || {}).tag || "";
  const READY = holes.length; // final "ready" position
  let cur = 0;

  const tour = $("#tour");
  const anim = $("#tourAnim");
  const imgA = $("#tourImgA");
  const imgB = $("#tourImgB");
  let activeLayer = imgA;

  // Seed both crossfade layers so neither renders with an empty src.
  imgA.src = imgB.src = holes[0].image;

  // preload
  holes.forEach((hole) => { const im = new Image(); im.src = hole.image; });

  function showPhoto(src) {
    const incoming = activeLayer === imgA ? imgB : imgA;
    const swap = () => { incoming.classList.add("is-on"); activeLayer.classList.remove("is-on"); activeLayer = incoming; };
    incoming.src = src;
    if (incoming.complete) swap();
    else incoming.onload = swap;
  }

  function paint(i) {
    if (i === READY) {
      tour.classList.add("is-ready");
      showPhoto(P.P1);
      $("#tourTag").style.display = "none";
      $("#tourName").textContent = "Ready to play?";
      $("#tourDesc").textContent = "16 handmade holes across 3 themed rooms. Come see them for real.";
      $("#tourPos").style.display = "none";
      $("#tourBook").classList.remove("hidden");
    } else {
      tour.classList.remove("is-ready");
      const hole = holes[i];
      showPhoto(hole.image);
      const tag = $("#tourTag");
      tag.style.display = "";
      tag.textContent = tagFor(hole.room);
      $("#tourName").textContent = hole.name;
      $("#tourDesc").textContent = hole.desc;
      $("#tourPos").style.display = "";
      $("#tourPos").textContent = `Hole ${i + 1} of ${holes.length}`;
      $("#tourBook").classList.add("hidden");
    }
    document.querySelectorAll(".tour__thumb").forEach((t) => t.classList.toggle("is-active", +t.dataset.i === i));
  }

  function setActive(i) {
    i = (i + (READY + 1)) % (READY + 1);
    cur = i;
    if (reduce) { paint(i); return; }
    anim.classList.add("swap");
    setTimeout(() => { paint(i); anim.classList.remove("swap"); }, 280);
  }

  // Thumbnails grouped by room + a final "ready" tile
  const thumbBtn = (i, label, child) =>
    h("button", { class: "tour__thumb", "data-i": i, "aria-label": label, title: label, onclick: () => setActive(i) }, child);

  const group = (label, rows) =>
    h("div", { class: "tour__group" }, h("span", { class: "tour__group-label", text: label }), h("div", { class: "tour__group-row" }, rows));

  const groups = WP.rooms.map((room) =>
    group(
      room.tag,
      holes
        .map((hole, gi) => ({ hole, gi }))
        .filter((o) => o.hole.room === room.id)
        .map(({ hole, gi }) => thumbBtn(gi, hole.name, h("img", { src: hole.image, alt: "", loading: "lazy" })))
    )
  );
  const readyBtn = thumbBtn(READY, "Ready to play", icon("flag"));
  readyBtn.classList.add("ready");
  groups.push(group("Finish", [readyBtn]));
  $("#tourThumbs").replaceChildren(...groups);

  $("#tourPrev").replaceChildren(icon("arrowL"));
  $("#tourNext").replaceChildren(icon("arrowR"));
  $("#tourPrev").addEventListener("click", () => setActive(cur - 1));
  $("#tourNext").addEventListener("click", () => setActive(cur + 1));
  tour.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") { e.preventDefault(); setActive(cur + 1); }
    if (e.key === "ArrowLeft") { e.preventDefault(); setActive(cur - 1); }
  });

  // Swipe on the feature photo
  let sx = null;
  const photo = $("#tourPhoto");
  photo.addEventListener("pointerdown", (e) => { sx = e.clientX; });
  photo.addEventListener("pointerup", (e) => {
    if (sx === null) return;
    const dx = e.clientX - sx;
    sx = null;
    if (Math.abs(dx) > 40) setActive(cur + (dx < 0 ? 1 : -1));
  });

  paint(0);

  /* ---------------- Reviews ---------------- */
  const marquee = $("#reviewMarquee");
  const track = $("#reviewTrack");
  const card = (r) =>
    h(
      "figure",
      { class: "quote" },
      h("span", { class: "stars", text: "★★★★★" }),
      h("blockquote", {}, h("p", { text: r.quote })),
      h("figcaption", { class: "quote__by", text: `${r.author}, via ${r.via}` })
    );

  if (WP.reviews.length <= 1) {
    // One real review: show a single centred card, no scrolling.
    marquee.classList.add("marquee--single");
    track.replaceChildren(...WP.reviews.map(card));
  } else {
    // Several: seamless infinite marquee (set duplicated so -50% loops cleanly).
    const first = WP.reviews.map(card);
    const second = WP.reviews.map((r) => {
      const node = card(r);
      node.setAttribute("aria-hidden", "true");
      return node;
    });
    track.replaceChildren(...first, ...second);
    if (!reduce) {
      const setWidth = track.scrollWidth / 2; // forces layout; no rAF needed
      track.style.animationDuration = Math.max(24, Math.round(setWidth / 70)) + "s";
    }
  }

  // Socials strip: images not shown elsewhere on this page (hero=P4, groups=seat).
  const social = [P.P1, P.P2, P.P3, P.P5];
  $("#socialTiles").replaceChildren(
    ...social.map((src, i) =>
      h(
        "a",
        { href: WP.brand.socials.instagram, target: "_blank", rel: "noopener", "aria-label": `Instagram post ${i + 1}` },
        h("img", { src, alt: "", loading: "lazy" })
      )
    )
  );
  $("#followBtn").href = WP.brand.socials.instagram;

  WP.markReveals();
})();
