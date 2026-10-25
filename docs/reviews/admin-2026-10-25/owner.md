**WellyPutt owner's review: admin dashboard demo**

**1. Would I sign? Not from this demo.**

What builds trust:
- **01-overview** opens with a greeting, today's count, money taken, money owed, the next 7 days with load bars, and a "Needs you" list. That is how I'd want to start my day.
- **05-calendar-month** reads cleanly. I can see the shape of November at a glance.
- **09-booking-panel-actions** has an audit timeline on the booking, and the cancel text spells out the policy and the non-refundable deposit. That protects me in a dispute.
- **07-bookings-list** has filters, an Owing column and CSV export, which my bookkeeper would use.

What breaks trust straight away:
- **02-overview-expanded**: "taken today $2,983", and **$2,899 of it is `whole_venue_hire`**. We don't sell that. On my first click my biggest earner is someone else's product.
- **03-calendar-week-thisweek**: `whole_venue_hire`, "Demo Cam 2 / Dana 3 / Eli 4". Tue 20 has a booking on a day we're closed to the public.
- **14-reports**: Revenue "month to date" is mostly 3× $2,899 whole_venue_hire. GST shows $0.00 on $2,899 sales. The run sheet's Notes column says "[DEMO] seeded booking".
- **00-signin**: a "Bearer token" field and an "A Admin" logo. My front-desk staff would ask what a bearer token is, and I'd look silly.
- **12-customers**: "demo70-1792884093176@example.invalid" over and over. It looks like a test database, not my business.
- **15-audit**: raw UUIDs and `manual_payment_recorded`.

**2. Business questions**

What I can answer today:
- Today's bookings and headcount.
- Bookings and guests for the next 7 days.
- A rough "still owed" total ($11,498, but it's inflated by fake data).
- Which held bookings are unpaid ("Needs you").

What I can't answer:
- **Group pipeline**: I can't see enquiries, deposits paid against balances due, or which parties are at risk.
- **No-shows**: there's a "Mark no-show" button but no count or rate anywhere.
- **Revenue by week or month** in a trend or chart. Rebound has charts. I don't.
- **Which room is busy**: there are no rows per resource or room.
- **A payments ledger**: there's no Payments tab, though Rebound has one.
- **Reviews**: no Reviews tab either, which Rebound also has.
- **Concession vs adult vs Family Pass sales**.

**3. Things shown wrong about my business**
- **Another venue's data**: `whole_venue_hire` at $2,899 and the Demo Cam/Dana/Eli bookings (03, 02, 14, 05: Tue Nov 3 and Tue Nov 10).
- **Private sessions aren't exclusive**: **04-calendar-week-next** Mon 26 shows a 14:00 Private Session next to 11:30 rounds and a 17:00 whole_venue_hire overlapping a 17:00 Private Session. The Peak row says 27/40 when a private booking should make it 40/40, full. This would double-book my venue in real life.
- **The maintenance block is ignored**: Tue 27 14:00–17:00 (13-blocks) is drawn as hatching, but the 13:00 and 16:00 private sessions and a 17:00 whole_venue_hire sit inside or across it.
- **Fake prices that look real**: every Birthday, Company Outing and Private Session is $99. **08** shows a 12-guest birthday for $99, which is $8.25 a head while walk-ins pay $24. A private session of 25+ is also $99. Someone will believe these numbers.
- **8B4VSA**: the payment column says "processing", but a manual payment of $24.75 shows "succeeded".
- **Capacity mislabelled**: "6 guests expected of 40 places" compares a whole day's total against 40 people on the course at once. Mon 26 shows "78 guests" with a green bar, which reads as fine when it isn't.
- **11-new-booking** offers only Adults and Children. There's no Concession and no Family Pass.
- **"Needs you"** is sorted furthest-away first (Thu 19 before Thu 12). It should show the most urgent first.

**4. Top 8 changes, ranked**
1. **Wipe and re-seed with WellyPutt-only data**: realistic names, a few no-shows and cancellations, my real ticket mix, and no "[DEMO]" notes. **MUST-FIX-BEFORE-DEMO**
2. **Make Private Session block the whole venue** (fix the calendar overlap and peak count), and **stop bookings inside closures and on closed Tue/Wed** for public packages. **MUST-FIX-BEFORE-DEMO**
3. **Show group prices as "TBC"**, or label them clearly as placeholders, instead of $99 and 25%. **MUST-FIX-BEFORE-DEMO**
4. **Use real names instead of raw keys**: `whole_venue_hire` and `manual_payment_recorded` should be readable labels, and drop the UUIDs. Branded sign-in with email/password, no "Bearer token". **MUST-FIX-BEFORE-DEMO**
5. **Turn the booking panel's text boxes into proper controls**: payment method as Cash/EFTPOS/Bank buttons, a date picker instead of typing "YYYY-MM-DD", and a preview-then-confirm step for refunds and cancels like Rebound has. Also fix the "processing" status on 8B4VSA. **MUST-FIX-BEFORE-DEMO**
6. **Fix the capacity numbers**: show peak concurrent players out of 40 per time slot, not the daily total, and make the week view readable on busy days (Thu 29 is unreadable). **MUST-FIX-BEFORE-DEMO**
7. **Add a group pipeline and no-show reporting**: deposits in, balances due, conversion, and no-show rate by month. Add a revenue trend chart and a Payments tab to match Rebound. **LATER**, but promise them on the call.
8. **Add rows per room in the calendar, a Reviews tab, and a customer view with visit count and spend**. **LATER**

**Bottom line:** the overall shape is good. But at $4k I'd stop the call the moment I saw another venue's $2,899 hire in my revenue figure and private sessions overlapping public rounds. Fix items 1–6 and I'd take a second look.