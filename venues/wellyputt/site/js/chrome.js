/* WellyPutt - shared chrome: header, footer, live open-status, scroll
   progress, mobile menu, reveal-on-scroll, and a reusable lightbox.

   Nothing here builds markup from data: every node is created with
   document.createElement and every value is set as text or an attribute
   (tests/security/static-rules.test.js, "frontend never turns data into
   markup"). WP.h and WP.icon are the shared builders the page scripts use. */
(function () {
  const WP = window.WP;
  const $ = (s, r = document) => r.querySelector(s);

  /* ---- DOM builders -------------------------------------------------- */
  // h('a', { class: 'x', href: '/y', text: 'Label' }, ...children)
  // `text` sets textContent; on* takes a listener; everything else is an
  // attribute. Children may be nodes, strings or (nested) arrays.
  function h(tag, attrs, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
      else n.setAttribute(k, v === true ? "" : String(v));
    }
    add(n, children);
    return n;
  }
  function add(parent, kids) {
    for (const kid of kids) {
      if (kid === null || kid === undefined || kid === false) continue;
      if (Array.isArray(kid)) add(parent, kid);
      else parent.append(kid);
    }
  }
  WP.h = h;

  /* ---- Icons ---------------------------------------------------------
     Icons are DATA (shape specs), not markup strings, so they are built
     with createElementNS like any other node. `fill: true` icons are solid;
     the rest are stroked line icons. */
  const NS = "http://www.w3.org/2000/svg";
  const ICONS = {
    clock: { parts: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M12 7v5l3 2" }]] },
    pin: { parts: [["path", { d: "M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11Z" }], ["circle", { cx: 12, cy: 10, r: 2.5 }]] },
    dollar: { parts: [["path", { d: "M12 3v18M8 7.5a3 3 0 0 1 3-3h2a3 3 0 0 1 0 6h-2a3 3 0 0 0 0 6h2a3 3 0 0 0 3-3" }]] },
    timer: { parts: [["circle", { cx: 12, cy: 13, r: 8 }], ["path", { d: "M12 13V9M9 2h6M18 6l1.5-1.5" }]] },
    leaf: { parts: [["path", { d: "M4 20c0-8 6-14 16-14 0 10-6 16-14 16-1 0-2-.5-2-2Z" }], ["path", { d: "M9 15c2-3 5-5 8-6" }]] },
    recycle: { parts: [["path", { d: "M7 19l-3-5 4-2M17 19h5l-2.5-5M9 5l3-2 3 5-4 2" }], ["path", { d: "M4 14l2-3M20 14l-3 5h-6" }]] },
    ball: {
      parts: [
        ["circle", { cx: 12, cy: 12, r: 8 }],
        ["circle", { cx: 9, cy: 10, r: 1, fill: "currentColor" }],
        ["circle", { cx: 13, cy: 9, r: 1, fill: "currentColor" }],
        ["circle", { cx: 11, cy: 13, r: 1, fill: "currentColor" }],
      ],
    },
    arrowR: { parts: [["path", { d: "M5 12h14M13 6l6 6-6 6" }]] },
    arrowL: { parts: [["path", { d: "M19 12H5M11 6l-6 6 6 6" }]] },
    flag: { parts: [["path", { d: "M6 21V4M6 4h11l-2 3 2 3H6" }]] },
    instagram: {
      parts: [
        ["rect", { x: 3, y: 3, width: 18, height: 18, rx: 5 }],
        ["circle", { cx: 12, cy: 12, r: 4 }],
        ["circle", { cx: 17.5, cy: 6.5, r: 1, fill: "currentColor" }],
      ],
    },
    facebook: { fill: true, parts: [["path", { d: "M14 9h3V6h-3c-2 0-3 1.3-3 3.3V11H9v3h2v6h3v-6h2.3l.7-3H14V9.5c0-.3.2-.5.5-.5Z" }]] },
    tiktok: { fill: true, parts: [["path", { d: "M15 3c.3 2.2 1.6 3.8 3.8 4v3c-1.4 0-2.7-.4-3.8-1.1V15a6 6 0 1 1-6-6c.3 0 .7 0 1 .1v3.1A3 3 0 1 0 12 15V3h3Z" }]] },
  };

  function icon(name) {
    const spec = ICONS[name];
    if (!spec) return document.createTextNode("");
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    if (spec.fill) {
      svg.setAttribute("fill", "currentColor");
    } else {
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "2");
    }
    for (const [tag, attrs] of spec.parts) {
      const node = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      svg.append(node);
    }
    return svg;
  }
  WP.icon = icon;
  WP.iconNames = Object.keys(ICONS);

  // Every page opens at the top, even when you were at the bottom of another
  // page: disable the browser's scroll restoration and force the top on first
  // run, on full load, and on back/forward (bfcache) restore.
  try { if ("scrollRestoration" in history) history.scrollRestoration = "manual"; } catch (e) {}
  function wpScrollTop() {
    if (location.hash) return; // keep in-page anchor links working
    try { window.scrollTo(0, 0); } catch (e) {}
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
  }
  wpScrollTop();
  window.addEventListener("load", wpScrollTop);
  window.addEventListener("pageshow", wpScrollTop);

  /* ---- Money -------------------------------------------------------- */
  WP.money = (n) => "$" + n;

  /* ---- Live open status --------------------------------------------- */
  function aucklandNow() {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Pacific/Auckland",
      weekday: "long",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const get = (t) => parts.find((p) => p.type === t).value;
    let hour = parseInt(get("hour"), 10);
    if (hour === 24) hour = 0;
    return {
      weekday: get("weekday"),
      min: hour * 60 + parseInt(get("minute"), 10),
      md: get("month") + "-" + get("day"),
    };
  }
  const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const rowFor = (name) => WP.hours.find((h2) => h2.day === name);
  function isPeak(md) {
    return (WP.peakRanges || []).some(([a, b]) => md >= a && md <= b);
  }
  function hoursOn(name, peak) {
    const r = rowFor(name);
    if (!r) return null;
    return peak ? r.peak : r.off;
  }
  function label12(x) {
    const ap = x >= 12 ? "pm" : "am";
    let hh = x % 12;
    if (hh === 0) hh = 12;
    return hh + ap;
  }
  function computeStatus() {
    try {
      const now = aucklandNow();
      const peak = isPeak(now.md);
      const today = hoursOn(now.weekday, peak);
      const nextOpen = (fromIdx) => {
        for (let i = 1; i <= 7; i++) {
          const d = DAYS[(fromIdx + i) % 7];
          const hh = hoursOn(d, peak);
          if (hh) return { day: i === 1 ? "tomorrow" : d, open: hh[0] };
        }
        return null;
      };
      const idx = DAYS.indexOf(now.weekday);
      if (!today) {
        const n = nextOpen(idx);
        return { open: false, text: n ? `Closed today · opens ${n.day} ${label12(n.open)}` : "Closed today" };
      }
      const [o, c] = today;
      const openMin = o * 60;
      const closeMin = c * 60;
      if (now.min < openMin) return { open: false, text: `Opens today at ${label12(o)}` };
      if (now.min < closeMin) return { open: true, text: `Open now · until ${label12(c)}` };
      const n = nextOpen(idx);
      return { open: false, text: n ? `Closed now · opens ${n.day} ${label12(n.open)}` : "Closed now" };
    } catch (e) {
      return { open: null, text: "See today's hours" };
    }
  }
  WP.status = computeStatus();

  /* ---- Header ------------------------------------------------------- */
  const NAV = [
    { label: "The Course", href: "/the-course.html", page: "course" },
    { label: "Groups", href: "/groups.html", page: "groups" },
    { label: "About", href: "/about.html", page: "about" },
    { label: "FAQ", href: "/faq.html", page: "faq" },
  ];
  const current = document.body.dataset.page || "";

  const navLinks = (curr) => NAV.map((n) => h("a", { href: n.href, text: n.label, "aria-current": n.page === curr ? "page" : null }));

  const logo = (cls) => h("a", { class: cls, href: "/", "aria-label": "WellyPutt home" }, h("img", { src: WP.brand.logo, alt: "WellyPutt Mini Golf" }));

  const header = $("#site-header");
  if (header) {
    header.className = "header";
    const ham = h("button", { class: "hamburger", "aria-label": "Open menu", "aria-expanded": "false" }, h("span"));
    header.replaceChildren(
      h(
        "div",
        { class: "wrap header__bar" },
        logo("header__logo"),
        h("nav", { class: "header__nav", "aria-label": "Primary" }, navLinks(current)),
        h(
          "div",
          { class: "header__actions" },
          h("a", { class: "btn btn--ghost btn--sm header__gift", href: "/gift-cards.html", text: "Gift cards", "aria-current": current === "gift" ? "page" : null }),
          h("a", { class: "btn btn--primary btn--sm", href: "/app/", text: "Book a round" }),
          ham
        )
      )
    );

    // Mobile menu
    const closeBtn = h("button", { class: "mobile-menu__close", "aria-label": "Close menu", text: "×" });
    const menuNav = h(
      "nav",
      { "aria-label": "Mobile" },
      h("a", { href: "/", text: "Home" }),
      navLinks(current),
      h("a", { href: "/gift-cards.html", text: "Gift cards", "aria-current": current === "gift" ? "page" : null })
    );
    const menu = h(
      "div",
      { class: "mobile-menu" },
      h("div", { class: "mobile-menu__top" }, logo("header__logo"), closeBtn),
      menuNav,
      h("a", { class: "btn btn--primary btn--block", href: "/app/", text: "Book a round" }),
      h("div", { class: "mobile-menu__foot" }, h("p", { text: WP.brand.address }))
    );
    document.body.append(menu);

    const openMenu = () => { menu.classList.add("is-open"); ham.setAttribute("aria-expanded", "true"); document.body.style.overflow = "hidden"; };
    const closeMenu = () => { menu.classList.remove("is-open"); ham.setAttribute("aria-expanded", "false"); document.body.style.overflow = ""; };
    ham.addEventListener("click", openMenu);
    closeBtn.addEventListener("click", closeMenu);
    menuNav.querySelectorAll("a").forEach((a) => a.addEventListener("click", closeMenu));
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
  }

  /* ---- Footer ------------------------------------------------------- */
  const footer = $("#site-footer");
  if (footer) {
    footer.className = "footer";
    const s = WP.brand.socials;
    const social = (href, label, name) => h("a", { href, "aria-label": label, target: "_blank", rel: "noopener" }, icon(name));
    const col = (title, items) => h("div", { class: "footer__col" }, h("h4", { text: title }), h("ul", {}, items.map((i) => h("li", {}, i))));

    footer.replaceChildren(
      h(
        "div",
        { class: "wrap" },
        h(
          "div",
          { class: "footer__grid" },
          h(
            "div",
            { class: "footer__col footer__logo" },
            h("img", { src: WP.brand.logo, alt: "WellyPutt Mini Golf" }),
            h("p", { class: "muted", style: "max-width:34ch", text: "Wellington's most epic mini golf experience. Bookings & walk-ins welcome." }),
            h("div", { class: "footer__socials" }, social(s.instagram, "Instagram", "instagram"), social(s.facebook, "Facebook", "facebook"), social(s.tiktok, "TikTok", "tiktok"))
          ),
          col("Visit", [
            document.createTextNode(WP.brand.address),
            h("a", { href: WP.brand.maps, target: "_blank", rel: "noopener", text: "Get directions →" }),
            h("a", { href: "/visit.html", text: "Hours & parking" }),
          ]),
          col("Contact", [h("a", { href: "mailto:" + WP.brand.email, text: WP.brand.email }), h("a", { href: WP.brand.phoneHref, text: WP.brand.phone })]),
          col("Explore", [
            h("a", { href: "/the-course.html", text: "The Course" }),
            h("a", { href: "/groups.html", text: "Groups" }),
            h("a", { href: "/about.html", text: "About" }),
            h("a", { href: "/faq.html", text: "FAQ" }),
            h("a", { href: "/gift-cards.html", text: "Gift Cards" }),
          ])
        ),
        h(
          "div",
          { class: "footer__bottom" },
          h("span", { text: "Proudly created by the Escape Mate team · © WellyPutt / Kirbiza Ltd" }),
          h("span", {}, h("a", { href: "/faq.html#policies", text: "T&Cs" }), document.createTextNode(" · "), h("a", { href: "/faq.html#policies", text: "Cancellation Policy" }))
        )
      )
    );
  }

  /* ---- Scroll progress (golf ball) ---------------------------------- */
  const fill = h("div", { class: "scroll-fill" });
  const track = h("div", { class: "scroll-track" }, fill);
  const ball = h("div", { class: "scroll-ball" });
  document.body.append(track, ball);
  let ticking = false;
  function onScroll() {
    const el = document.documentElement;
    const max = el.scrollHeight - el.clientHeight;
    const p = max > 0 ? el.scrollTop / max : 0;
    fill.style.width = p * 100 + "%";
    ball.style.left = `calc(${p * 100}% - 5px)`;
    ticking = false;
  }
  window.addEventListener("scroll", () => {
    if (!ticking) { requestAnimationFrame(onScroll); ticking = true; }
  }, { passive: true });
  onScroll();

  /* ---- Reveal on scroll --------------------------------------------- */
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduce && "IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }),
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
    );
    const mark = () => document.querySelectorAll(".reveal:not(.in)").forEach((el) => io.observe(el));
    mark();
    WP.markReveals = mark;
  } else {
    document.querySelectorAll(".reveal").forEach((el) => el.classList.add("in"));
    WP.markReveals = () => {};
  }

  /* ---- Reusable lightbox -------------------------------------------- */
  const lbImg = h("img", { alt: "" });
  const lbTag = h("span", { class: "tag" });
  const lbTitle = h("h3");
  const lbDesc = h("p");
  const lbPrev = h("button", { class: "carousel__btn", "data-dir": "-1", "aria-label": "Previous" }, icon("arrowL"));
  const lbNext = h("button", { class: "carousel__btn", "data-dir": "1", "aria-label": "Next" }, icon("arrowR"));
  const lbClose = h("button", { class: "lightbox__close", "aria-label": "Close", text: "×" });
  const lb = h(
    "div",
    { class: "lightbox", role: "dialog", "aria-modal": "true" },
    lbClose,
    h("div", { class: "lightbox__panel" }, lbImg, h("div", { class: "lightbox__body" }, lbTag, lbTitle, lbDesc, h("div", { class: "lightbox__nav" }, lbPrev, lbNext)))
  );
  document.body.append(lb);

  let lbItems = [];
  let lbIdx = 0;
  function renderLb() {
    const it = lbItems[lbIdx];
    if (!it) return;
    lbImg.src = it.image;
    lbImg.alt = it.name;
    lbTag.textContent = it.tag || "";
    lbTag.style.display = it.tag ? "" : "none";
    lbTitle.textContent = it.name;
    lbDesc.textContent = it.desc;
  }
  WP.openLightbox = function (items, idx) {
    lbItems = items;
    lbIdx = idx || 0;
    renderLb();
    lb.classList.add("is-open");
    document.body.style.overflow = "hidden";
  };
  function closeLb() { lb.classList.remove("is-open"); document.body.style.overflow = ""; }
  lbClose.addEventListener("click", closeLb);
  lb.addEventListener("click", (e) => { if (e.target === lb) closeLb(); });
  [lbPrev, lbNext].forEach((b) =>
    b.addEventListener("click", () => {
      lbIdx = (lbIdx + parseInt(b.dataset.dir, 10) + lbItems.length) % lbItems.length;
      renderLb();
    })
  );
  window.addEventListener("keydown", (e) => {
    if (!lb.classList.contains("is-open")) return;
    if (e.key === "Escape") closeLb();
    if (e.key === "ArrowRight") lbNext.click();
    if (e.key === "ArrowLeft") lbPrev.click();
  });

  /* ---- Generic carousel wiring -------------------------------------- */
  WP.initCarousel = function (root) {
    const vp = root.querySelector(".carousel__viewport");
    const prev = root.querySelector('[data-car="prev"]');
    const next = root.querySelector('[data-car="next"]');
    const count = root.querySelector(".carousel__count");
    if (!vp) return;
    if (prev && !prev.firstChild) prev.replaceChildren(icon("arrowL"));
    if (next && !next.firstChild) next.replaceChildren(icon("arrowR"));
    const items = Array.from(vp.children);
    const step = () => (items[0] ? items[0].getBoundingClientRect().width + 18 : 320);
    function update() {
      const i = Math.round(vp.scrollLeft / step()) + 1;
      if (count) count.textContent = `${Math.min(i, items.length)} / ${items.length}`;
      if (prev) prev.disabled = vp.scrollLeft < 4;
      if (next) next.disabled = vp.scrollLeft + vp.clientWidth >= vp.scrollWidth - 4;
    }
    if (prev) prev.addEventListener("click", () => vp.scrollBy({ left: -step(), behavior: "smooth" }));
    if (next) next.addEventListener("click", () => vp.scrollBy({ left: step(), behavior: "smooth" }));
    vp.addEventListener("scroll", () => requestAnimationFrame(update), { passive: true });
    window.addEventListener("resize", update);
    update();
  };

  /* ---- Accordion wiring --------------------------------------------- */
  WP.initAccordions = function (root) {
    (root || document).querySelectorAll(".acc").forEach((acc) => {
      const q = acc.querySelector(".acc__q");
      const a = acc.querySelector(".acc__a");
      q.addEventListener("click", () => {
        const open = acc.classList.toggle("is-open");
        a.style.maxHeight = open ? a.scrollHeight + "px" : 0;
      });
    });
  };
})();
