/* WellyPutt - The Course page: scroll-driven room scenes. Nodes are built
   with WP.h, never assembled as markup (tests/security/static-rules.test.js). */
(function () {
  const WP = window.WP;
  const $ = (s) => document.querySelector(s);
  const h = WP.h;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  $("#courseHeroBg").style.backgroundImage = `url('${WP.photos.P1}')`;

  // "Good to know   rule · rule · rule"
  const rules = [];
  WP.courseRules.forEach((rule, i) => {
    if (i > 0) rules.push(document.createTextNode("  ·  "));
    rules.push(document.createTextNode(rule));
  });
  $("#rulesStrip").replaceChildren(h("div", {}, h("b", { text: "Good to know  " }), rules));

  const TINT = { ocean: "#14323c", tinyland: "#16291f", cityscape: "#20292d" };
  const scenesWrap = $("#scenes");
  const courseBg = $("#courseBg");

  // Build a scene per room
  const scenesEls = WP.rooms.map((room) => {
    const holes = WP.holes.filter((x) => x.room === room.id);

    const layerA = h("img", { class: "layer", src: room.image, alt: "" });
    const layerB = h("img", { class: "layer", src: room.image, alt: "" });
    const name = h("h3", { class: "scene__name" });
    const desc = h("p", { class: "scene__desc" });
    const count = h("span", { class: "scene__count" });
    const dots = holes.map(() => h("span", { class: "scene__dot" }));

    const sticky = h(
      "div",
      { class: "scene__sticky" },
      h("div", { class: "scene__wm" }, h("span", { text: room.name })),
      h(
        "div",
        { class: "scene__inner" },
        h("div", { class: "scene__photo" }, layerA, layerB),
        h(
          "div",
          { class: "scene__panel" },
          h("div", { class: "scene__anim" }, h("span", { class: "tag tag--ghost", text: room.tag }), name, desc),
          h("div", { class: "scene__dots" }, dots, count)
        )
      )
    );

    const mobile = h(
      "div",
      { class: "scene__mobile" },
      h("div", { class: "scene__mobile-wm", text: room.name }),
      h("p", { class: "scene-intro reveal", text: room.intro }),
      holes.map((hole) =>
        h(
          "div",
          { class: "scene-hole reveal" },
          h("div", { class: "scene-hole__photo" }, h("img", { src: hole.image, alt: hole.name, loading: "lazy" })),
          h("h3", { text: hole.name }),
          h("p", { text: hole.desc })
        )
      )
    );

    const el = h("section", { class: "scene", "data-room": room.id, "data-tint": TINT[room.id] || "#1f3a33" }, sticky, mobile);
    el._room = room;
    el._holes = holes;
    el._nSteps = holes.length + 1;
    el._step = -1;
    el.style.height = el._nSteps * 100 + "vh";
    scenesWrap.append(el);
    return el;
  });

  function showPhoto(scene, src) {
    const layers = scene.querySelectorAll(".scene__photo .layer");
    const current = scene._cur || layers[0];
    const incoming = current === layers[0] ? layers[1] : layers[0];
    incoming.style.zIndex = "2";
    current.style.zIndex = "1";
    incoming.style.transition = "none";
    incoming.style.opacity = "0";
    const reveal = () => {
      incoming.getBoundingClientRect(); // commit the opacity:0 start state
      incoming.style.transition = reduce ? "none" : "opacity 0.6s var(--ease)";
      incoming.style.opacity = "1";
    };
    incoming.onload = null;
    incoming.src = src;
    if (incoming.complete) reveal();
    else incoming.onload = reveal;
    scene._cur = incoming;
  }

  // Size each room's outlined watermark so the whole word fits the viewport width.
  function fitWatermarks() {
    const target = window.innerWidth * 0.92;
    scenesEls.forEach((scene) => {
      const span = scene.querySelector(".scene__wm span");
      if (!span) return;
      span.style.fontSize = "100px";
      const natural = span.getBoundingClientRect().width;
      if (!natural) return;
      span.style.fontSize = Math.min((100 * target) / natural, window.innerHeight * 0.44) + "px";
    });
  }

  function apply(scene, step) {
    const room = scene._room;
    const holes = scene._holes;
    const nm = scene.querySelector(".scene__name");
    const ds = scene.querySelector(".scene__desc");
    if (step === 0) {
      nm.textContent = room.name;
      ds.textContent = room.intro;
      scene.querySelector(".scene__count").textContent = "Room intro";
    } else {
      const hole = holes[step - 1];
      nm.textContent = hole.name;
      ds.textContent = hole.desc;
      scene.querySelector(".scene__count").textContent = `${step} of ${holes.length}`;
    }
    scene.querySelectorAll(".scene__dot").forEach((dot, i) => dot.classList.toggle("on", step > 0 && i === step - 1));
    showPhoto(scene, step === 0 ? room.image : holes[step - 1].image);
  }

  function paint(scene, step) {
    const anim = scene.querySelector(".scene__anim");
    if (reduce) { apply(scene, step); return; }
    anim.classList.add("swap");
    setTimeout(() => { apply(scene, step); anim.classList.remove("swap"); }, 210);
  }

  // Initialise first frame of each scene
  scenesEls.forEach((s) => apply(s, 0));
  fitWatermarks();

  function onScroll() {
    const vh = window.innerHeight;
    const y = window.scrollY;
    let activeTint = TINT[WP.rooms[0].id];
    scenesEls.forEach((scene) => {
      const sticky = scene.querySelector(".scene__sticky");
      const top = scene.getBoundingClientRect().top + y;
      if (y + vh * 0.5 >= top) activeTint = scene.dataset.tint;
      if (sticky.offsetParent === null) return; // static / mobile: CSS handles it
      const track = scene.offsetHeight - vh;
      const p = track > 0 ? Math.min(1, Math.max(0, (y - top) / track)) : 0;
      const n = scene._nSteps;
      const step = Math.min(n - 1, Math.floor(p * n));
      if (step !== scene._step) { scene._step = step; paint(scene, step); }
    });
    courseBg.style.backgroundColor = activeTint;
  }

  if (reduce) {
    scenesWrap.classList.add("is-static");
  } else {
    let ticking = false;
    window.addEventListener("scroll", () => { if (!ticking) { requestAnimationFrame(() => { onScroll(); ticking = false; }); ticking = true; } }, { passive: true });
    window.addEventListener("resize", () => { fitWatermarks(); onScroll(); });
    onScroll();
  }

  WP.markReveals();
})();
