/* WellyPutt - shared content for the mock site.
   Copy is from wellyputt.co.nz (kept verbatim where the spec notes it).
   Images are local WebP/PNG in assets/img (no external image URLs). */
(function () {
  const img = (f) => "/assets/img/" + f; // root-absolute: the shared chrome and the booking app at /app/ use these too

  const WP = {};

  /* ---- Brand / contact ---------------------------------------------- */
  WP.brand = {
    name: "WellyPutt",
    tagline: "Mini Golf",
    logo: img("logo.png"),
    email: "hello@wellyputt.co.nz",
    phone: "0210 8100 567",
    phoneHref: "tel:+6402108100567",
    address: "Level 1, 5 Wigan St, Te Aro, Wellington",
    addressShort: "5 Wigan St, Te Aro",
    maps: "https://maps.google.com/?q=5+Wigan+St,+Te+Aro,+Wellington",
    socials: {
      instagram: "https://instagram.com/WellyPuttMiniGolf",
      facebook: "https://facebook.com/WellyPuttMiniGolf",
      tiktok: "https://tiktok.com/@WellyPuttMiniGolf",
    },
    handle: "@WellyPuttMiniGolf",
    rating: "5.0",
    reviews: "80",
  };

  /* ---- Signature hero/section photos (P1 to P5) --------------------- */
  WP.photos = {
    P1: img("photo-p1.webp"), // group playing at hole 3 on the Ocean Room boardwalk
    P2: img("photo-p3.webp"), // group in the themed rooms (mates)
    P3: img("photo-p2.webp"), // two people laughing by the waka sail
    P4: img("photo-p4.webp"), // big group cheering in the dark room
    P5: img("photo-p5.webp"), // green-lit Tinyland reaction shot
    seat: img("photo-seat.webp"), // green-lit seating area / couch
  };

  /* ---- Pricing ------------------------------------------------------ */
  WP.prices = { from: 18, adult: 24, kid: 18, concession: 20, family: 66 };

  /* ---- Rooms & holes (course order) --------------------------------- */
  WP.rooms = [
    {
      id: "ocean",
      name: "The Ocean Room",
      tag: "Ocean Room",
      image: img("room-ocean.webp"),
      intro:
        "WellyPutt's theming is inspired by Wellington culture and lifestyle. The first of the 3 themed rooms represents the Pacific origins of Aotearoa New Zealand.",
    },
    {
      id: "tinyland",
      name: "Tinyland",
      tag: "Tinyland",
      image: img("room-tinyland.webp"),
      intro:
        "Inspired by Wellington and New Zealand's incredible clout in the fantasy movie-making game. A fire-breathing dragon, a magical windmill and Tinyland itself, with multiple ball-rolling options. Stay a while and explore.",
    },
    {
      id: "cityscape",
      name: "The Wellington Cityscape",
      tag: "Wellington Cityscape",
      image: img("room-cityscape.webp"),
      intro:
        "A miniature Wellington, full of nods to the windy wonder we call home. Slosh down Cuba Street's bucket fountain, steer around the cable car and kick off with the Phoenix at the Cake Tin. SO much more than just mini-golf.",
    },
  ];

  WP.holes = [
    {
      room: "ocean",
      name: "The Swirly Dirly Whirly",
      hook: "Sink it and see where the current takes it.",
      desc:
        "Wild waters are very much part of NZ's shores and rivers, and in the Ocean Room you'll find our whirlpool contraption. Sink your ball into the pool and see where the current takes it!",
      image: img("hole-swirly.webp"),
    },
    {
      room: "ocean",
      name: "The Tsunami!",
      hook: "A 2-metre loop-de-loop. Whack it.",
      desc:
        "The Ocean Room features our incredible 2-metre loop-de-loop. Whack that ball and watch it fly!",
      image: img("hole-tsunami.webp"),
    },
    {
      room: "tinyland",
      name: "The Windmill",
      hook: "A classic, with two holes to choose from.",
      desc:
        "A mini golf classic! Vicious Wellington winds make these fins spin like crazy, so timing is everything. This one actually features 2 holes to aim for, but choose carefully!",
      image: img("hole-windmill.webp"),
    },
    {
      room: "tinyland",
      name: "The Dragon",
      hook: "Find the path. Don't wake him.",
      desc:
        "Hoarding his pile of gold in Tinyland is our ferocious dragon! Find the path to the hole, but don't wake him!",
      image: img("hole-dragon.webp"),
    },
    {
      room: "tinyland",
      name: "The Catapult",
      hook: "Yes, a catapult. At mini golf.",
      desc:
        "While exploring the stunning Pōneke bush, you come across a mysterious catapult. What else is there to do but hurl your ball into the caves and see where it comes out! Bet you've never played with a catapult at a mini golf before!",
      image: img("hole-catapult.webp"),
    },
    {
      room: "cityscape",
      name: "Cable Car",
      hook: "Time it right or get run over.",
      desc:
        "Two cable cars march up and down the mountain unstoppably. Time your shot to perfection or get your ball run over!",
      image: img("hole-cablecar.webp"),
    },
    {
      room: "cityscape",
      name: "Anyone for Foosball?",
      hook: "One-on-one at the Cake Tin.",
      desc:
        "Don your Phoenix shirt and play one-on-one with a team-mate at the Cake-Tin Stadium. You might get a hole in one, or your team mate might score first and make life so much harder!",
      image: img("hole-foosball.webp"),
    },
    {
      room: "cityscape",
      name: "Earthquake Machine",
      hook: "Shake the city, ride the skyline.",
      desc:
        "Shake those high-rise buildings to step up your game. Once your ball gets to the top, watch it travel across the whole Wellington skyline. Then walk your way through an obstacle course of tiny iconic buildings.",
      image: img("hole-earthquake.webp"),
    },
    {
      room: "cityscape",
      name: "The Legendary Harbour Monster",
      hook: "The final hole. Mind the jaws.",
      desc:
        "Finally, at the end of your round, watch as our legendary harbour monster of Wellington's ocean shore gobbles up your ball to finish your game. Be careful of those chomping jaws!",
      image: img("hole-harbourmonster.webp"),
    },
  ];

  /* ---- Founders ----------------------------------------------------- */
  WP.founders = [
    {
      name: "David Kirby",
      title: "Director & Founder",
      photo: img("founder-david.webp"),
      blurb:
        "Building a mini golf course was David's idea. Seven years running Escape Mate, a builder of tracks, runways and an epic Bucket Fountain replica, and always up for a pun.",
      bio: [
        "David has spent the past 7 years as the general manager of Escape Mate, providing his cheerful, patient and kind guidance through challenging escape games to players of all ages and backgrounds.",
        "David is also super organized and takes great care of his guests. Always up for a bit of banter and cracks pretty awesome jokes, he always appreciates a good pun or two. He also has the best taste in music of the entire team.",
        "Building a mini golf course was David's idea. Besides a ton of other tasks and responsibilities, he was the one ensuring that the ball is always “ROLLING WELL”.",
        "David designed and built several of the holes, structures, scenes and obstacles. He especially enjoyed demolishing walls, building tracks and runways for golf balls, and developing epic concepts and solutions, including solely constructing an epic replica of the Bucket Fountain.",
      ],
    },
    {
      name: "Izabella Venter",
      title: "Art Director & Founder",
      photo: img("founder-izabella.webp"),
      blurb:
        "Izabella founded Escape Mate in 2015 after a career in photo and film. She designs how everything looks and moves, and makes sure the course is LOOKING PRETTY.",
      bio: [
        "Izabella previously worked in photo and film and in early 2015 she established Escape Mate.",
        "Together with Rory and David they developed several escape rooms from scratch with high-tech, player-triggered electronics and immersive set designs. Izabella has been designing and managing all escape room projects, game structures, puzzles and tactile challenges since.",
        "In late 2022 David and Izabella founded WellyPutt and built the game together with Rory and a few other brilliant people.",
        "Izabella loves nature, and dreams up resourceful, environmentally friendly methods to make stuff. She is here to ensure the course and scenery is “LOOKING PRETTY” and enchanting, and she's very keen on action, adding dynamic things to games. A good pun makes her day.",
      ],
    },
  ];

  /* ---- Opening hours ------------------------------------------------ */
  WP.hours = [
    { day: "Monday", off: [10, 18], peak: [10, 18] },
    { day: "Tuesday", off: null, peak: [10, 18] },
    { day: "Wednesday", off: null, peak: [10, 20] },
    { day: "Thursday", off: [10, 20], peak: [10, 20] },
    { day: "Friday", off: [10, 20], peak: [10, 20] },
    { day: "Saturday", off: [10, 20], peak: [10, 20] },
    { day: "Sunday", off: [10, 20], peak: [10, 20] },
  ];
  // Peak date ranges (NZ school holidays + Christmas). PLACEHOLDER, client to
  // confirm exact dates each year. Format: ["MM-DD","MM-DD"] inclusive.
  WP.peakRanges = [
    ["01-01", "01-31"],
    ["04-12", "04-27"],
    ["07-05", "07-20"],
    ["09-27", "10-12"],
    ["12-15", "12-31"],
  ];
  WP.overrides = {};

  /* ---- Reviews ------------------------------------------------------
     REAL reviews only, all 5 stars, from WellyPutt's Google listing (plus
     Luke, featured on their own site). Never invent review text. Long reviews
     are verbatim contiguous excerpts (words unchanged). The homepage shows the
     seamless marquee when there is more than one, or a single centred card plus
     a "read all on Google" link when there is only one. */
  WP.reviewsUrl = "https://www.google.com/maps/search/?api=1&query=WellyPutt+Mini+Golf+Wellington";
  WP.reviews = [
    {
      quote:
        "Visited on a work team outing and was blown away with the course! 16 super creative holes, the artwork is amazing, loads of variety and interesting elements to keep things competitive, and great fun all round.",
      author: "Ed B.",
      via: "Google",
    },
    {
      quote:
        "This mini golf is absolutely crazy, so creative. This is the most fun course I have ever played at. You have to try this when in Wellington!",
      author: "Fan",
      via: "Google",
    },
    {
      quote:
        "What a great day for family or friends! This course is so much fun and so much more than just mini golf. The course is set up in New Zealand themes; Moana, Wellington, and Hobbiton. The details are amazing!",
      author: "Julie A.",
      via: "Google",
    },
    {
      quote:
        "Great fun! Very friendly and welcoming staff and the holes were such fun! Very creative and quintessentially Wellington. We had a great time.",
      author: "Rachel D.",
      via: "Google",
    },
    {
      quote:
        "Awesome mini golf! We had spoken about doing this a couple of times and then did it. Really awesome holes. Loved all the Wellington features!",
      author: "Ange S.",
      via: "Google",
    },
    {
      quote:
        "I really liked the DIY creative vibe of this mini putt and how there are a few different ways to play several of the holes. We had fun and will return.",
      author: "Kimberley G.",
      via: "Google",
    },
    {
      quote:
        "Definitely wins the award for most unique Mini Golf experience in Wellington. Having played the Witching Hour, Carlucci Land and Holey Moley this definitely has the edge with the hole design and themes around Wellington and wider NZ. Well designed and fun!",
      author: "Luke",
      via: "Google",
    },
  ];

  /* ---- Scorecard deal partners -------------------------------------- */
  // cat: "food" | "activity" | "online"
  WP.partners = [
    { name: "Escape Mate", loc: "Escape rooms, Wellington", deal: "Escape rooms for $25pp", note: "Usually $45pp. Book ahead on 0210 225 4443, or pay a 20% deposit online.", cat: "activity" },
    { name: "Sweet Axe Throwing", loc: "Wellington Central & Brewtown", deal: "20% off an axe-throwing session", note: "Booking essential.", cat: "activity" },
    { name: "Smash Room Wellington", loc: "Wellington Central & Brewtown", deal: "Buy one crate, get the 2nd half price", note: "Booking essential.", cat: "activity" },
    { name: "Ye Olde Pinball Shoppe", loc: "Bond St", deal: "Free token when you buy 10", note: "One transaction only.", cat: "activity" },
    { name: "Hey Day Beer Co.", loc: "Tap Room, Cuba St", deal: "Free chips with 2 drinks", note: "Cuba St Tap Room only.", cat: "food" },
    { name: "Hell Pizza", loc: "Cuba St", deal: "Snack pizza + wedges for $15", note: "In-store or online with the scorecard code. Cuba St only.", cat: "food" },
    { name: "Fork & Brewer", loc: "Bond St", deal: "10% off tasting trays", note: "One transaction only.", cat: "food" },
    { name: "Mean Doses Taproom", loc: "Tory St", deal: "10% off food & drinks", note: "One transaction only.", cat: "food" },
    { name: "Lovy's Eatery", loc: "Wellington", deal: "10% off food & drinks", note: "One transaction only.", cat: "food" },
    { name: "Mini Bar", loc: "Courtenay Place", deal: "10% off your first round", note: "One transaction only.", cat: "food" },
    { name: "Epic Hospitality bars", loc: "Vinyl, Saint Diablo, El Barrio, Eva, Shady Lady", deal: "$5 off any purchase", note: "One transaction only.", cat: "food" },
    { name: "Wellington Zoo", loc: "Online gift store", deal: "20% off online gift store", note: "Online store only.", cat: "online" },
    { name: "Weta Workshop", loc: "Online tour tickets", deal: "10% off tour tickets", note: "Booked online only.", cat: "online" },
  ];

  /* ---- FAQ (verbatim answers, regrouped; no em dashes) -------------- */
  WP.faqCategories = [
    {
      id: "visiting",
      label: "Visiting",
      items: [
        {
          q: "What's WellyPutt?",
          a: "WellyPutt is a labour of love that spans 16 epic, adventure-filled holes. We believe it really is an awesome spectacle that provides players with never-before-seen hole design, featuring both mechanical contraptions and interactive playable features like a foosball table and even a catapult! It's so much more than just mini-golf!",
        },
        {
          q: "When are you open?",
          a: "PEAK TIME (School Holidays & Christmas Season): Monday to Tuesday 10am-6pm, Wednesday to Sunday 10am-8pm.\nOFF-PEAK (Term-Time): Monday 10am-6pm, Tuesday and Wednesday CLOSED*, Thursday to Sunday 10am-8pm.\nLast entry is the same time as closing; if you make it in before closing you can stay and complete your round.\n*Large team and private session bookings are still possible during these times, subject to availability. We recommend enquiring at least 24 hours ahead by emailing hello@wellyputt.co.nz. Deposit payments are required for bookings outside regular hours.",
        },
        {
          q: "How long does it take?",
          a: "WellyPutt is designed to be a challenging course that should leave you feeling you got your money's worth. Most teams take around 60-90 minutes to get around, depending on team size, how busy we are, and how good at mini-golf you are!",
        },
        {
          q: "Where are you located and how do we find you?",
          a: "Our address is 5 Wigan St in the CBD. We're through the big glass door and up the big staircase. You'll find us on the corner of Wigan & Taranaki St. There's also a handy cut-through from the corner of Cuba St and Vivian St if you're new to Wellington.",
        },
        {
          q: "What's the parking situation?",
          a: "Wigan St is a coupon parking zone: free for up to 2 hours during the day, after 6pm in the evenings, and all day on weekends. 2 hours is plenty of time for a round. You don't need to display anything during these times (just read the blue signs). There's also pay-by-the-hour street parking on Taranaki St and surrounding streets (Cuba St, Abel Smith St, Vivian St). The private car park next to us is NOT part of the mini-golf, so please don't park there as you risk being towed. WellyPutt does not accept responsibility for any fines, towing or car issues during your visit.",
        },
        {
          q: "What are the rules?",
          a: "WellyPutt operates much like any other mini-golf, except for when it doesn't. There are sure to be a few surprises and unique holes along the way, and when that's the case there'll be a handy 'How To Play' sign to guide you through. Maximum shots per hole is 10, so please stick to this, especially during busy times, so you don't hold up the queue! We also ask that you don't sit or stand on any of the gorgeous art sculptures. We very much encourage posing for photos and videos, so tag us @WellyPuttMiniGolf on Instagram, TikTok and Facebook!",
        },
        {
          q: "Is there an age limit?",
          a: "WellyPutt is an awesome option for all ages from years 6 and up. Under 12s will need to be supervised by a full-paying adult (over 18). We're also a great option for birthday parties, staff do's, date night, family get-togethers and nights out with the mates!",
        },
        {
          q: "Is it safe?",
          a: "Yes absolutely! Providing, like any activity, that you follow the rules. There's a handy list of general house rules on-site, and your Putt-Master will go through a few quick do's and don'ts before you tee off. Even if you've never played mini-golf before, you'll know exactly what to do. The building also has a 100% NBS rating in case things get a bit shaky!",
        },
        {
          q: "Is there wheelchair access?",
          a: "Unfortunately not. Our venue is on Level 1 of an old building with no elevator. We regret that this is the case and hope to make changes to this in the future.",
        },
      ],
    },
    {
      id: "booking",
      label: "Booking & Prices",
      items: [
        {
          q: "How much does a game cost?",
          a: "Adults: $24pp · Kids (Under 16s): $18pp · Concessions (Students / Gold Card / Community Services Card holders): $20pp* · Family Pass (2 Adults & 2 Kids OR 1 Adult & 3 Kids): $66.\n*You MUST show a valid concession card on-site to be eligible. Online 'Concession' bookings that can't present a valid card can pay the difference on arrival.",
        },
        {
          q: "Do we need to book?",
          a: "Depends! We accept walk-ins, so feel free to pop along anytime during opening hours. If you're a big group or just want to guarantee your spot, book online to reserve your game. Just note we require full payment in advance for online bookings, as we have limited spaces per session. For really big groups or whole-venue hire, plan a group booking and we'll guide you from there.",
        },
      ],
    },
    {
      id: "groups",
      label: "Groups",
      items: [
        {
          q: "Do you do private sessions?",
          a: "Private sessions are available for large or corporate groups (ideal for teams of 25+). Plan a group booking online, or email hello@wellyputt.co.nz for more information. [Note: Groups page currently says 40+, to confirm.]",
        },
      ],
    },
    {
      id: "gift",
      label: "Gift Cards",
      items: [
        {
          q: "Can I buy a Gift Card?",
          a: "Absolutely! Head to the Gift Cards page and follow the prompts. You can send it straight to someone, send it to yourself to print at home, or buy it for yourself.",
        },
      ],
    },
    {
      id: "food",
      label: "Food & Drink",
      items: [
        {
          q: "Do you serve refreshments?",
          a: "Absolutely! WellyPutt prides itself on supporting local establishments and providers at our well-stocked temperance bar, so the team can enjoy the best quality refreshments from around the Wellington area. We have the finest range of non-alcoholic beers, ciders and cocktails, plus soft drinks for the little ones! PLEASE NOTE: although our bar is non-alcoholic, we operate a strict Under-25 policy for all alcohol-style drinks and you may be asked for ID if you're lucky enough to look under the drinking age.",
        },
      ],
    },
    {
      id: "policies",
      label: "Policies",
      items: [
        {
          q: "Cancellation Policy",
          a: "Cancellations for bookings during regular opening hours must be made 48 hours before the scheduled start time. The exception is large/corporate and/or private sessions during the holiday season (November and December), when the cancellation period is 7 days. No-shows or cancellations outside this time must pay the full balance.\nLarge groups of 6 or more must finalise team numbers ahead of time; full payment is taken for any missing parties that didn't give required notice.\nDuring the busy holiday season (Nov/Dec) all large teams of 6+ must pay in full before arrival.\nNo refunds after any of the above cancellation periods, after game time has passed, or for no-shows.\nLate arrivals of more than 15 minutes during busy periods may have their booking cancelled if we're at capacity, with no refund.\nRefunds incur a minimum $5 processing fee. All deposits for large team/corporate bookings are non-refundable.\nOnly one form of discount voucher may be used at a time, and vouchers must be used before payment.",
        },
        {
          q: "Terms & Conditions",
          a: "All 'Concession' tickets purchased online MUST show a valid card/ID on-site to claim the discount. While every care is taken, WellyPutt Mini Golf and Kirbiza Ltd accept no responsibility for injuries, loss, damage or theft during your visit; players play at their own risk. All groups of children under 12 MUST be accompanied by at least 1 full-paying adult (over 18). By purchasing a ticket you agree photos taken for social media may be used in future marketing (let us know in writing if you don't agree). You may be charged for damage caused by carelessness or vandalism. Management may refuse entry to anyone too intoxicated to play responsibly. Shoes must be worn at all times (closed-toe preferred, jandals OK). No smoking or vaping, no alcohol, and no outside food or drink without prior permission. Please follow the lit Fire Exit signs in an evacuation.",
        },
      ],
    },
  ];

  /* ---- Rules strip for The Course ----------------------------------- */
  WP.courseRules = [
    "Max 10 shots per hole",
    "Look for the 'How To Play' sign on special holes",
    "Please don't sit or stand on the sculptures",
    "Photos encouraged, tag @WellyPuttMiniGolf",
  ];

  window.WP = WP;
})();
