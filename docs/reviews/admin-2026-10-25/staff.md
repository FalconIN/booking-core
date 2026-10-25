**WellyPutt admin: front-desk review (Putt-Master on a tablet, busy Saturday)**

**a) Walk-in family, 2A+2K, next free slot, take payment.** About 12 taps plus typing, and it breaks.
- Go to + New booking (11). Nothing shows which slot is free next, so I have to check Calendar → Day first (06) and guess a gap.
- I type the start time into a free-text "HH:MM" box (admin.js:594). The form only asks for Adults and Children, so there's no Concession and no Family Pass. venue.json:59 has a $66 Family Pass, but I can't apply it, so the family gets charged 2×$24 + 2×$18 = $84. I'd be overcharging them $18.
- I can't see the price before pressing Create. After that the booking sits in "held". To take the money I scroll the panel, type "eftpos" by hand into the placeholder `cash | eftpos | bank_transfer`, then press the button twice because it uses an armed confirm (09).

**b) Phone call: company outing of 20, next Friday, deposit later.** About 10 taps. It works, but it's unclear.
- The "No hold expiry" checkbox (11) is how I hold it without a deposit, but nothing on screen says so.
- There's no deposit amount on the form and no "send deposit link" button. The booking then sits in "Needs you" as "held, unpaid" (01) with no due date and no reminder button. Rebound has Balances Due with reminders (REF §8).
- Nothing warns me that 20 guests at peak go over capacity.

**c) Birthday group pays $74.25 balance by EFTPOS.** About 6 taps, and the result looks wrong.
- I search the ref, open 8B4VSA, then type "eftpos" and press Mark balance paid twice (08/09).
- The Payment column still says "processing" after a manual payment succeeded (07 vs 08), so I'm not sure whether they've actually paid.
- "Mark arrived" sits in a separate row, so it's another step.

**d) Group 20 min late, move them to a later slot.** About 8 taps of typing, and it's blind.
- Move needs a Reason plus a date typed as `YYYY-MM-DD` and a time typed as `HH:MM` (09, admin.js:338).
- There's no list of free slots, I can't drag on the calendar, and it doesn't flag a clash before I commit. The late-arrival rule (venue.json:398) appears nowhere.

**e) Customer cancels 3 days out.** A preview does show before I press anything, but it reads as a contradiction: "The policy refunds 100% at this notice, so $0.00 goes back. The $24.75 deposit is non-refundable" (09).
- There's no breakdown: what was paid, what's kept, the $5 fee, and the 7-day Nov/Dec rule for large groups.
- The "Refund override" field and a separate red Refund form sit right next to it, so a double refund is easy.

**f) Today's run sheet and who's next.** It's under **Reports**, which isn't where I'd look (14). The run sheet has:
- no customer names or phone numbers, and no arrived/not-arrived status
- "1 adults, 1 children"
- "On arrival $0.00"
- `whole_venue_hire` from another venue
- "[DEMO] seeded booking" notes

Overview (01/02) has no "next arriving" strip. Print is just `window.print()` and prints the revenue table too.

**g) Look up by phone.** Bookings search (07) or Customers (12) works in 2–3 taps. Customers needs an explicit Search tap, and the customer page (admin.js:656) shows bookings with no balance (it hard-codes 0 owing), so I can't see from there whether someone still owes money.

**Top 8 staff pain points, ranked**

1. **Another client's data shows in WellyPutt.** `whole_venue_hire` $2,899 and "Demo Cam/Dana/Eli" appear in 02, 03, 05, 06 and 14, and "$2,983 taken today" is mostly that. Izabella will spot it straight away. **MUST-FIX-BEFORE-DEMO**
2. **Walk-in booking can't pick ticket types.** No Concession or Family Pass, no price preview, no "next free slot" (11, admin.js:595). The family in (a) gets overcharged. **MUST-FIX-BEFORE-DEMO**
3. **Payment method, move date and move time are typed into free-text boxes.** Payment should be EFTPOS/Cash/Bank buttons, move should be a slot picker. Today it's typo-prone and slow on a tablet (08/09, admin.js:334-338). **MUST-FIX-BEFORE-DEMO**
4. **Cancel preview reads as a contradiction** ("100%… $0.00") and doesn't itemise the deposit or $5 fee (09, admin.js:305). **MUST-FIX-BEFORE-DEMO**
5. **Calendar is unreadable and looks wrong.**
   - Thursday lanes collapse to "10: 2 g" (04).
   - Private (exclusive) sessions sit alongside other bookings.
   - The Tue 27 maintenance block overlaps two bookings (04, 13).
   - It has no per-room rows, which Kenan's brief asked for (CONTEXT.md:7).

   **MUST-FIX-BEFORE-DEMO**
6. **Payment status contradicts itself.** 8B4VSA shows "processing" in the list but "succeeded" in the panel (07/08). "6 guests of 40 places" compares a day's total against how many can play at once (01). **MUST-FIX-BEFORE-DEMO**
7. **No Today/run sheet tab built for the desk.** The run sheet is buried in Reports, with no names, arrival status or next-up list, and the print includes revenue (14). Rebound has a dedicated Today tab (REF §8). **LATER**, but at least add names and hide revenue from print before the demo.
8. **Raw dev text everywhere.**
   - "Bearer token" sign-in (00)
   - audit actions like `manual_payment_recorded` and UUIDs (09, 15)
   - "Source admin" (08)
   - a "Calendar" button on the Calendar page (03)
   - a "Resource" free-text box on Blocks (13)
   - nothing in Blocks deletion stops a slip (admin.js:635)

   **LATER**, except the sign-in screen and the audit text in the panel, which should be fixed before the demo.

**Missing compared with Rebound:** no Payments tab, no Reviews, no Balances Due or reminders, and no Upcoming/Past split on Bookings (REF §4, §5, §9).