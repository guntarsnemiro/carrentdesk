# CarRentDesk — Shipyard AI Selection Hack demo (3 minutes)

Logistics: slides optional, due 17:45 to marta@shipyardai.org, title "CarRentDesk PRESENTATION". Demos 18:00.

## Slide 1 — What we do (~1 min)
**CarRentDesk: bookings for independent car rentals**
- I run a car rental. My website alone brought in €90K of online bookings in 6 months.
- I had to cancel 220 of those bookings because I had no cars free.
- Those customers went to Discover Cars / Economy Bookings, which mostly serve Sixt and Hertz and charge 25–30%.
- CarRentDesk sends that demand to local independent rentals instead.

Say: "Small rentals lose bookings every day because they're invisible online. I lived it: 220 customers I turned away. CarRentDesk is a marketplace where they get booked directly and keep 100% of the rental."

## Slide 2 — The challenge for these 2 days
**Can a customer book a car in any city today?**
- Marketplace cold start: 6,591 rental companies listed in 148 cities, but only 32 claimed and 49 real cars bookable.
- Goal: make every target city bookable now, without waiting for operators.

## Slide 3 — What we built (live demo)
**Live booking in 121 cities, built in 2 days**
- CarRentDesk-run supply: 4 car classes in each of 121 cities, 484 bookable cars, real VW photos, kept out of the public directory.
- Booking flow: dates → trip total → insurance and extras → small card fee to confirm; rental paid at pickup.
- Fee model: 10% of the booking, €19 minimum, €39 cap.
- Kill switch: live booking off for the whole platform or one city.
- Real operator problems fixed today: duplicate profile redirects to the real page; free full-insurance/no-deposit loophole closed; city page leads straight into bookable cars.

Demo (~40s): Varna city page → pick dates → choose a car → options → checkout.

## Slide 4 — What worked, what didn't
- Worked: every city is bookable; real operators signing up and adding cars (VarnaRentals joined with 6 cars).
- Didn't: first car photos were AI-generated and looked fake — switched to real press photos.
- Didn't: zero real bookings in the last 7 days. Supply alone isn't enough; customers need to trust the page.
- Open risk: selling cars we don't own — need guaranteed hand-off to a local partner, or refund.

Say: "A well-reasoned failure counts: AI images destroyed trust, and supply alone didn't create bookings."

## Slide 5 — What we learned
- Trust beats features: real photos, clear price, obvious "pay at pickup".
- Operator data is messy (duplicates, missing prices, €0 insurance) — the platform must guard against it automatically.
- AI let a one-person team ship a marketplace across 121 cities in 2 days.

## Slide 6 — Next 3 months (Shipyard Season 3)
1. Fulfillment engine: every booking confirmed by a local partner or refunded with an alternative; fulfillment rate per city, pull supply below 70%.
2. Money-back guarantee at checkout + 48-hour minimum before pickup.
3. Convert operators: 6,591 listed → 100 operators with real cars.
4. First 100 real paid bookings, starting where people already search (163 demand signals).

## Judging map
- What you shipped → live demo (slide 3)
- Velocity → slide 3 list of what changed in 2 days
- Edge → founder runs a rental, €90K proof, 220 lost bookings
- AI depth → slide 5 + AI in the product
- Cohort fit → add 1–2 lines on mentor feedback acted on

## To fill in / fix
- Challenge announced at kickoff; what mentors said at the two check-ins.
- Fee framing: "customer pays a 10% booking fee; operator keeps 100%" (old deck says "10% commission").
- Deploy before 18:00 or demo from localhost.
