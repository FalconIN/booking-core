/* The Witching Hour — site content layer (DEMO mock).
   This is a sales demo: reviews are FAKE and clearly demo-only (the brief
   asks for faked reviews). Prices,
   deals, hours and addresses are from the public brief; anything unconfirmed
   is marked TODO(verify) in BRIEF.md. No external image URLs — every visual is
   CSS glow or an inline SVG motif built in chrome.js. */
(function () {
  const WH = {};

  /* ---- Brand / contact ---------------------------------------------- */
  WH.brand = {
    name: 'The Witching Hour',
    tagline: 'Glow-in-the-dark haunted mini golf',
    email: 'boo@thewitchinghour.co.nz', // TODO(verify) — not in brief
    phone: '04 666 0000', // TODO(verify) — placeholder
    phoneHref: 'tel:+6446660000',
    socials: {
      instagram: 'https://instagram.com/thewitchinghour',
      facebook: 'https://facebook.com/thewitchinghour',
      tiktok: 'https://tiktok.com/@thewitchinghour',
    },
    handle: '@thewitchinghour',
    rating: '4.9',
    reviews: '140',
  };

  /* ---- Locations ----------------------------------------------------- */
  WH.locations = [
    {
      id: 'brewtown',
      name: 'Haunting Hutt',
      place: 'Brewtown, Upper Hutt',
      scene: 'witch',
      photo: '/assets/img/skulls-shelf.webp',
      photoAlt: 'A shelf of glowing skulls under blacklight at Haunting Hutt',
      addr: 'Unit 30, 23 Blenheim St, Maidstone, Upper Hutt',
      maps: 'https://maps.google.com/?q=Brewtown+Upper+Hutt',
      blurb: 'Two courses under one roof: the family-friendly Classic and the 15+ XXX. Play either, or take on all 26 holes as a Combo.',
      courses: ['Classic course — witches, spiders & skeletons (all ages)', 'XXX course — zombies, clowns & catacombs (15+ only)'],
      hours: [
        { d: 'Mon', h: 'Closed' },
        { d: 'Tue – Thu', h: '11:00 – 20:00' },
        { d: 'Fri – Sat', h: '11:00 – 21:30' },
        { d: 'Sun', h: '11:00 – 18:30' },
      ],
    },
    {
      id: 'wgtn_city',
      name: 'Scary City',
      place: 'Wellington City, Te Aro',
      scene: 'ghost',
      photo: '/assets/img/hole-cave.webp',
      photoAlt: 'A player putting through a foggy cave hole at Scary City',
      addr: '7 Forresters Lane, off Tory St, Te Aro, Wellington',
      maps: 'https://maps.google.com/?q=7+Forresters+Lane+Te+Aro+Wellington',
      blurb: '13 haunted holes in the heart of town. One cursed course, endless screams — perfect for a date night or an after-work fright.',
      courses: ['City course — 13 haunted holes (all ages)'],
      hours: [
        { d: 'Mon', h: 'Closed' },
        { d: 'Tue – Thu', h: '14:00 – 21:00' },
        { d: 'Fri', h: '14:00 – 22:30' },
        { d: 'Sat', h: '12:00 – 22:30' },
        { d: 'Sun', h: '12:00 – 17:30' },
      ],
    },
  ];

  /* ---- Everyday pricing (per person, cents → dollars for display) ---- */
  WH.pricing = [
    { pkg: 'Classic round', where: 'Haunting Hutt', adult: 18, teen: 15, child: 10, note: 'Family friendly' },
    { pkg: 'XXX round', where: 'Haunting Hutt', adult: 18, teen: 15, child: null, note: '15+ only · no under-15s' },
    { pkg: 'Combo — 26 holes', where: 'Haunting Hutt', adult: 30, teen: 25, child: 20, note: 'Both courses (incl. XXX)' },
    { pkg: 'City round', where: 'Scary City', adult: 18, teen: 15, child: 10, note: '13 holes' },
  ];
  WH.tiers = 'Teen 13–17 · Child 5–12 · under-12s need a paying adult';

  /* ---- Deals (flat price; window + location drive availability) ------ */
  // available:false renders greyed-out "currently unavailable" (models the
  // real core toggle on these two packages).
  // Where a deal is playable drives its tag colour everywhere it's shown
  // (WH.whereTag in chrome.js) — Haunting Hutt purple, Both sites pink —
  // rather than each deal carrying its own arbitrary colour.
  WH.deals = [
    { name: 'Family Pass', price: 55, where: 'Both sites', when: null, available: true,
      desc: '2 adults + 2 kids. Lollies for the littlies and a half-price 2nd round at Haunting Hutt.' },
    { name: 'Mates & Dates', price: 100, where: 'Both sites', when: null, available: true,
      desc: '4 players + 4 drinks (one each). Round up the coven.' },
    { name: 'Creaky Bones', price: 25, where: 'Both sites', when: '6–7pm daily', available: true,
      desc: '1 round + 1 drink. The early-evening special for weary skeletons.' },
    { name: 'Little Critters', price: 10, where: 'Both sites', when: '3–4pm daily', available: true,
      desc: 'All ages, one spooky hour. Perfect after the school bell tolls.' },
    { name: 'Wicked Wednesdays', price: 13, where: 'Haunting Hutt', when: 'Wed 1–5pm', available: true,
      desc: 'Midweek curse-breaker. All ages, Upper Hutt only.' },
    { name: 'Eternal Putters', price: 70, where: 'Haunting Hutt', when: null, available: true,
      desc: '2 players, both courses, 2 drinks. Wander all 26 holes.' },
    { name: 'Happy Gilmore', price: 180, where: 'Haunting Hutt', when: null, available: true,
      desc: '4 players, both courses (26 holes), 8 drinks. Go full send.' },
    { name: 'Love at First Bite', price: null, where: 'Haunting Hutt', when: null, available: false,
      desc: '2 players, 2 cocktails, 1 pizza. A date to die for.' },
    { name: 'Hungry Gilmore', price: null, where: 'Haunting Hutt', when: null, available: false,
      desc: 'Happy Gilmore + 4 pizzas. Feed the whole crypt.' },
  ];

  /* ---- Corporate -------------------------------------------------------- */
  WH.corporate = {
    name: 'Corporate Ghouls',
    desc: 'Course + drink per head, or hire a whole site after dark. We quote every enquiry — tell us the date, the headcount and how brave your team is.',
  };

  /* ---- Why choose us -------------------------------------------------- */
  WH.why = [
    { icon: 'pin', title: 'Two haunted sites', text: 'Upper Hutt and Te Aro. Book either, or play both — one account, one basket.' },
    { icon: 'skull', title: 'Glow-in-the-dark', text: 'Blacklight, fog and projections. Not a strobe-free walk in the park, and we mean that.' },
    { icon: 'cocktail', title: 'Fully licensed bar', text: 'Themed cocktails, mocktails and cold ones at the end of your round.' },
    { icon: 'ticket', title: 'Deals for every crew', text: 'Families, mates, dates and corporate ghouls — there is a pass with your name carved on it.' },
    { icon: 'ghost', title: 'Walk-ins welcome', text: 'Booked out your coven? Pop in. Bookings just guarantee your slot.' },
    { icon: 'gift', title: 'Gift it forward', text: 'Vouchers for any amount, redeemable at either site. Never expire before the grave.' },
    { icon: 'witch', title: 'Corporate & private hire', text: 'Team-build in the dark, or take over a whole site after close. We quote every enquiry.' },
  ];

  /* ---- Reviews (FAKE — demo only) ------------------------------------ */
  WH.reviews = [
    { quote: 'Took the team here for a work do and we have NOT shut up about it since. The XXX course genuinely got a scream out of our CFO.', by: 'Priya, Scary City', },
    { quote: 'Kids did Little Critters at 3pm, we did Creaky Bones after. Perfect family afternoon, the fog is unreal.', by: 'The Okafor whānau', },
    { quote: 'Blacklight mini golf with cocktails? Date night sorted. Love at First Bite had better come back though.', by: 'Sam & Jordan', },
    { quote: 'Booked Happy Gilmore for a stag. All 26 holes, 8 drinks, zero survivors. 10/10 would be cursed again.', by: 'Tama, Haunting Hutt', },
    { quote: 'The putters glow. The skeletons move. My six-year-old was obsessed and so was I.', by: 'Megan R.', },
    { quote: 'Walked in on a Wicked Wednesday on a whim, best $13 I have spent in Upper Hutt.', by: 'Deano', },
  ];

  /* ---- Voucher tiers (shop — fake checkout wired in a later gate) ---- */
  WH.vouchers = [
    { amount: 30, label: 'A round for one', note: 'Covers a Classic or City round.' },
    { amount: 55, label: 'Family Pass', note: '2 adults + 2 kids, either site.' },
    { amount: 100, label: 'Mates & Dates', note: '4 players + 4 drinks.' },
    { amount: 0, label: 'Choose your own curse', note: 'Any amount from $10.' },
  ];

  /* ---- Pre-payment rules (shown before paying; brief's warnings) ----- */
  WH.rules = [
    { icon: 'bolt', title: 'Strobe hole', text: 'One hole uses strobe lighting. If you are affected by epilepsy, tell our staff and we will route you around it.' },
    { icon: 'ghost', title: 'No refunds if too scary', text: 'We cannot promise you will make it to hole 18. We can promise there are no refunds for cold feet.' },
    { icon: 'shoe', title: 'Uneven floor', text: 'Dark rooms, ramps and props. Flat, closed-toe shoes strongly advised.' },
    { icon: 'hand', title: 'Don’t touch the props', text: 'The ghouls bite back (and cost a fortune). Please look, don’t grab.' },
    { icon: 'paw', title: 'No dogs', text: 'Assistance animals aside, please leave the hounds at home.' },
    { icon: 'fog', title: 'Fog not guaranteed', text: 'We fog as often as we can, but machines need a breather. The scares do not.' },
  ];

  /* ---- FAQ ------------------------------------------------------------ */
  // NOTE: the XXX/Combo age rule and the cancellation policy below are still
  // TODO(verify) with Clay (see BRIEF.md S10 / venue.json "todo") - tracked
  // there, not in the copy itself, so nothing internal renders on the public
  // page.
  WH.faq = [
    { q: 'Is it actually scary?', a: 'It is campy, glow-in-the-dark horror — jump-scares and atmosphere, not a haunted house. The Classic course at Haunting Hutt and the whole Scary City course are family friendly. The XXX course is the dark one (zombies, clowns, catacombs) and is 15+ only.' },
    { q: 'What is the age limit on the XXX course?', a: 'XXX is 15 and over. If anyone in your group is under 15, book the Classic or City course instead, or play the Combo with the grown-ups only.' },
    { q: 'Do I need to book?', a: 'Walk-ins are welcome, but booking guarantees your slot — especially for deals with set times (Creaky Bones, Little Critters, Wicked Wednesdays) and for groups.' },
    { q: 'How long is a round?', a: 'Allow 45–60 minutes for a single course, longer for the 26-hole Combo. Last game starts about 30 minutes before close.' },
    { q: 'Can we have a drink?', a: 'Yes — both sites have a fully licensed, themed bar. Several deals include drinks (see Pricing & Deals).' },
    { q: 'Do you do corporate and private hire?', a: 'We do. Corporate Ghouls can be a course + drink per head or a whole-site takeover. Send an enquiry from the Contact page and we will quote you.' },
    { q: 'What is the cancellation policy?', a: 'Full refund if you cancel 48+ hours before your slot; no refund after that (cold feet from the fog doesn’t count).' },
    { q: 'What should I wear?', a: 'Flat, closed-toe shoes — the courses have ramps, uneven floors and the odd prop to dodge in the dark. Nothing fancy otherwise; it’s mini golf, not a séance.' },
    { q: 'Is there parking?', a: 'Both sites are in areas with nearby parking. If you need a closer drop-off or have mobility needs, message us on the Contact page before you come in and we’ll sort it out.' },
    { q: 'Is it wheelchair accessible?', a: 'Tell us on the Contact page before you book and we’ll walk you through step-free routes and what to expect at your chosen site.' },
    { q: 'What’s the largest group I can book online?', a: 'Up to 20 players per online booking. Bigger than that? Send a Corporate Ghouls enquiry instead and we’ll sort the whole crew.' },
  ];

  window.WH = WH;
})();
