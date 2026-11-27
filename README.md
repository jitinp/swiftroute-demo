# SwiftRoute Ops v2

A static web page that replays one working day at SwiftRoute (Thu 26 Nov 2026) parcel by parcel, and adds up what better coordination is worth in £ and hours. No login, no backend, no paid services. The optional AI step for driver texts is off unless a proxy is set up (see below).

The point is not the tool. It shows SwiftRoute's owner where the money goes: the data has **£149k a year of avoidable cost** against **£35.5k a year of profit**, and the **Impact** tab shows, line by line, how much of that a few simple tools could keep.

## Run it

```bash
cd app
python3 serve.py                   # http://localhost:8765, caching turned off
# open http://localhost:8765
```

`serve.py` is the standard Python file server with caching turned off. With plain `python3 -m http.server`, Chrome can keep old JavaScript after an update and show a mix of old and new screens; if that happens, press Cmd+Shift+R. It's all static files, so it deploys as is to any free static host (GitHub Pages, Netlify, Cloudflare Pages).

To rebuild the data and the reports (standard-library Python and plain Node, nothing to install):

```bash
python3 scripts/build_day.py       # ../data/*.csv -> data/day.json + data/sample_merchant_orders.csv
node test/parser_test.mjs          # parser hit rate, customer intents, address rule -> data/parser_report.json
```

## Screens

| Tab | What it's for |
|---|---|
| **Parcels** (home) | Every parcel for today and tomorrow, with order ref, merchant, customer, full address and postcode, zone, driver, stop number, window, ETA or done time, status and flags. Search by ref, postcode, merchant or name; filter by stage, city, driver, merchant and zone. Tick parcels to reassign them, move their date, hold them or text a confirm link in bulk. |
| **Parcel** (`#/p/ORD-…`) | One parcel: driver and vehicle, address, window, and its full timeline (intake, address check, route build, hub scan, load, driver texts, customer replies, dispatcher actions). Actions: change date, change window, reassign driver, edit address (re-checked on save), hold, cancel, text a confirm link. |
| **Issues** | v1's exception board, unchanged in substance: failed drops, stops at risk, driver texts, quiet drivers, admin pile, with one-click rebook / reassign / call. Today's real customer messages that need a person sit in their own collapsed list. |
| **+ Add orders** | Orders received so far by channel, compared with the data's channel mix. **Upload a merchant CSV** (one-click sample included) or **add one order** by hand. Every order is address-checked and assigned to a driver by zone. Shows the queue of addresses that still need a fix, with an "auto-text a confirm link" switch. |
| **Zones** | **All cities** (default): one table per city with every zone, parcels per driver, the owner who gets new orders, and a **Working** tick per driver. Untick it when someone is off: their parcels that haven't left the hub go to the other drivers. Pick one city for the map:  an SVG plot of parcels by lat/lng, coloured by driver (no map tiles, so it works offline), next to a zone × driver count table. Today (routes built by hand, as in the data) shows zones split across 3–4 vans; tomorrow shows one van per zone. Changing a zone's owner moves its open parcels, and new orders follow. |
| **Tomorrow** | Tomorrow's book by driver: load against van size, zones, the same plot and editable zone table. |
| **Impact** | The business case. An annual estimate built from the cost data with a capture-rate slider, next to profit, plus counters for what this replay actually did (failures avoided, questions auto-answered, addresses fixed, orders auto-assigned). It turns into an end-of-day summary at 19:00. |
| **Driver** (`#/driver/D-MAN-03`) | v1's offline-first driver app, reading the same timeline: offline switch, outbox, queue count, synced state, free-text box with the parser. |
| **Customer** (`#/t/ORD-…`) | v1's tracking page, plus "is this your address?" for flagged orders and states for tomorrow / on hold / cancelled / returned. |
| **Parser** | Parser hit rate, the share of customer messages that are "where is my parcel", and the address rule's accuracy. |

## Performance (history and before/after)

**Performance** shows Jun–Nov 2026 from `deliveries.csv`, `driver_shifts.csv` and `city_conditions.csv`, rolled up by `scripts/build_history.py` into `data/history.json` (457 KB, loaded when you first open the tab).

- **Group by** daily / weekly / monthly; **range** last 4 weeks / 3 months / all. Filter by **city, driver, zone**, or click a driver or zone row.
- **Tiles**: deliveries a day, minutes per stop (drive + walk + time at the door), first-attempt failure rate, late rate (first attempts only), margin per stop.
- **Why first attempts fail**: the data's failure reasons.
- **Why deliveries are late**: each route is traced stop by stop, and a late stop is labelled with its biggest delay. Jun–Nov: **84% slow drops** (extra minutes at earlier doors pile up; worst at low-rise flats), 9% traffic, 7% overbooked plans (the plan itself was past the window), under 1% road incidents. So lateness is a time-at-the-door problem more than a traffic one.
- **Drivers** and **zones** tables: per-day volume, hours and overtime, minutes per stop, failure and late rates, revenue and margin per stop, and what a 50p surcharge would bring in a year. Slowest zones first, for pricing.
- **Same day, without vs with the app**: for the replayed day, the data's own outcome for each attempted stop against the outcome after the app's texts, fixes and moves, with a typical day for context. On the full replay: first-attempt failures **13.9% → 13.3%**, "nobody home" 7.2% → 6.1%. Lateness is unchanged in the replay because real times are kept. With one driver or zone selected the counts are small, so read the direction, not the decimals.

## Start empty and upload your own orders

The first time you open the app, the demo day from the CSVs is loaded (today's 497 orders plus tomorrow's book). To try your own:

1. **+ Add orders** → **Clear all data and start empty**. All orders go; drivers, zones and hubs stay. The day restarts at 06:30, and it stays empty after a reload.
2. **Use the full-day file**: `data/sim_day_orders.csv`, 420 orders for today across the three cities. Customers and addresses come from `customers.csv`, so the address mix is realistic, and 2 rows are rejected on purpose. Or upload any CSV in the same format.
3. Press **▶ Play the day at 60×** on the Start here card, or drag the day slider. Today's uploaded orders are simulated through the day: hub scan at 07:30, vans out at 08:40, about 8 minutes a stop after each driver's other stops, and failures at the rates in `deliveries.csv` for that address quality (good 8%, vague 18%, wrong postcode 24%, more for cash on delivery). Delays, van problems, the knock-on plan, customer replies and the 19:00 sweep all apply. Orders dated today that arrive after 08:25 miss the vans and are carried to tomorrow.

**Restore the demo data** (on Add orders) brings the CSV day back. Regenerate the file with `python3 scripts/make_sim_orders.py`.

## Upload → draft → add

An uploaded CSV (or the sample / full-day file) opens a **draft**; nothing is added, assigned or texted until you press **Add**. Each row shows the zone, the driver the zone rule and today's rota would pick (with the reason), the address check, the **place type** and the **minutes at the door**, and whether it fits today or rolls to tomorrow. You can untick rows, override a driver, show only unverified addresses, and use **Send address check to all unverified**, which texts every flagged customer a confirm link (simulated SMS) when you press Add, once each. The header totals the place types and the hours at doors.

**Fixing rows in place.** Flagged rows are shaded and their address is editable right in the row: correct it and press **Re-check** (zone, driver and place type update at once), untick the per-row "text a confirm link" box, or untick **Add** to leave the order out. Rejected rows (no postcode, outside our cities) sit at the top in red with the same inputs and **Fix + include**. After **Add**, the result card lists every order that still needs you, with **Save + re-check**, **Text link / Text again**, **Cancel order** and **Text all not yet texted** on the same row. Fixed or cancelled rows grey out, and the "N need you" count goes down. No scrolling down to "Address needs a fix" is needed.

**Channels.** A file uploaded here is always recorded as **CSV upload**, whatever its `intake_channel` column says. The "Where today's orders came from" card explains each channel (API = the merchant's own system sends orders automatically; web portal = merchant staff type them into SwiftRoute's site; CSV upload; email and phone = SwiftRoute staff retype them). It shows today's counts next to the Jun–Nov shares, greyed, for comparison.

**Place type and door time.** Known addresses use the delivery history (`customers.csv`: property type and floor). New ones are read from the text: "Flat 4C" = flat on floor 4, a business name = office or shop, number + street = house, street only = not clear. Minutes at the door (walk from the van + hand-over) are medians from `deliveries.csv`: **house 3.4, flat with lift 5.2, low-rise flat 5.0–6.2 by floor, flat with no lift 7.7, office 5.6**. Floors 4–5 are the slow ones (7.4–7.9 min: often no lift); 6+ always had a lift in the data. On the 4,200 customer addresses the text rules get the type right **98.5%** of the time, and the door time is off by 0.3 min on average (`node test/address_class_test.mjs`; the misses are 57 offices written like house addresses). Built by `scripts/build_address_book.py` into `data/address_book.json`.

**Where it's used.** The driver sees each stop's type and door time, plus the day's total ("~3.7 h at doors, 23 flats, 20 houses"). ETAs, the "no time left before 17:30" check when assigning, simulated delivery times and the knock-on plan's spare time all add up drive (3.9 min) + door time per stop, instead of a flat 8 minutes.

## Days off: who's working

**+ Add orders → Who's working today** (and the **Working** row on Zones) has a tick per driver. Untick one and the plan is redone from scratch: their zones go to the others, and orders nobody has room for (capacity, or time before 17:30) move to **tomorrow, first on the route**, with a text to the customer. Tick them back on and the original plan returns. Changes made before the vans leave at 08:40, and any change for tomorrow, count as the rota for the whole day, so you can try different rotas. After 08:40, a change applies from that moment: parcels already on a van stay there and are left to the delay knock-on plan.

Try it: **Clear all data** → untick MAN 2 and LDS 3 → **Use the full-day file**. 22 orders roll to tomorrow. Tick LDS 3 back on and Leeds' roll-overs go back on today's routes; untick MAN 1 and MAN 4 and 69 roll.

## Who gets a new order, and what a delay does

**Assignment (automatic, nothing to click).** Upload or type an order → address check → postcode district gives the zone → the zone's **owner** gets it. If the owner is **off** that day, has a **van problem**, has **no time left** before 17:30 today (open stops × 8 min), or is **full** (van capacity, or usual stops + 10), it goes to the least-loaded available driver in the city. The reason is on the parcel, e.g. "MAN 3 is off that day, so MAN 4".

**Delay knock-on (proposed, one click).** Every minute the app re-projects each van's ETAs from its last stop, texted delays and van problems. If stops would land after **17:30** (90% of shifts in `driver_shifts.csv` end by 17:20; later is overtime at about £20/h), Issues shows one card per driver: move those stops to drivers with spare time (allowing 45 min to hand over), or, if nobody has room, rebook them for **tomorrow, first on the route**. It also texts the affected customers, including those staying on the late van. **Apply plan** does all of it; **Choose myself** picks the driver by hand. Parcels carried over by the 19:00 sweep also go first on tomorrow's route.

Not modelled: pickup from merchants (the data has no pickup addresses; everything leaves from the hub), and stop order inside a route (no route optimiser).

## The day clock

The clock in the header is shared by every tab. It starts paused at **06:30**, when the hub opens.

- The bar has one control, the **day slider**: drag it to any time from 06:30 to 19:30 (dragging pauses playback). **▶ Play the day at 60×** on the Start here card runs it on its own, about 13 minutes for the whole day.
- **Drag the day slider** to any minute (it pauses the replay; dragging back rewinds).
- Useful moments: 06:30 hub opens · 07:50 routes out · 08:40 vans out · 10:30 late orders · 13:15 the data's "now" · 17:00 last drops · 19:05 end of day.
- **Restore the demo data** (on + Add orders) clears every demo change and goes back to 06:30.

What happens, and where each part comes from:

| Time | What happens | Source |
|---|---|---|
| Overnight | 486 of today's 497 orders are already in (yesterday 09:00 to midnight); 11 more arrive before 08:00. Each one is address-checked as it arrives: 20% are flagged | `order_intake.csv` (channel, time, merchant, address quality at intake) |
| 06:30–07:45 | Dispatchers fix a few addresses by hand (23 today, as in the data). From 07:00 the app texts every flagged customer a confirm link | Fixes: `address_corrected_before_dispatch`. Texts and replies: **simulated** |
| 06:40–08:00 | Hub scans | `delivery_events.csv` |
| 07:49–07:57 | Routes released, built by hand: zones split across vans | `dispatch_activity.csv` (morning_route_build), `deliveries.csv` (driver, stop) |
| 08:00–08:45 | Vans loaded, out for delivery | `delivery_events.csv` |
| 08:45–13:15 | Deliveries, failures, today's 24 driver texts (arriving late when the driver had no signal) and 89 customer messages | **Real**: `deliveries.csv`, `driver_messages.csv`, `customer_enquiries.csv` |
| 13:15–19:00 | The 148 parcels still on vans at 13:15 | **Projected**: arrival time from the data; failure drawn at the data's own rates for that address quality and payment mode |
| From 09:00 | Tomorrow's orders keep arriving, each auto-assigned by zone | **Simulated**: last Friday's (20 Nov) orders replayed a week later, at the same times of day |
| 19:00 | End-of-day sweep: failed drops rebooked for tomorrow (refused ones returned to sender), then the summary | App rule |

## Demo script (about 10 minutes)

1. Open **Parcels** and press **▶ Play the day at 60×** on the Start here card (or drag the slider). The overnight batch is already in, and stages change as the hub scans parcels.
2. **Intake** → **Load the sample file**: 41 Marsden Flowers rows for tomorrow. 39 are accepted and 2 rejected (no postcode; Plymouth is outside the area). About 11 are flagged by the address check, and every order is assigned to a driver by zone. Then add one order by hand, e.g. "Flat above the bakery", M20 2BW: it's flagged vague.
3. **Zones**, Manchester, **Today** (around 08:40): Trafford Park, Oldham and Stockport are each split 3–4 ways across vans. Switch to **Tomorrow**: one colour per zone. Change Stockport's owner and the counts move.
4. **Parcels** → open a flagged parcel (e.g. `ORD-907273`). Its timeline shows the intake flag, the 07:00 text and the route build. Edit the address to "Flat 4B, Chapel Street": it re-checks as OK. Change the window, then reassign or move the date on another parcel: the driver's screen for that van updates.
5. Two tabs: **Driver** (`#/driver/D-MAN-03`) and **Issues**. Same as v1: tick **Offline**, fail the current stop, type `running 30 mins behind, roadworks. can anyone take my last few Stockport drops`, drag the day slider 15 minutes on, untick Offline. The Issues board shows the cards tagged "queued 15 min offline", and **Move drops** moves the stops.
6. **Customer**: open a flagged order, confirm the address or say "leave with neighbour". If that parcel fails later in the data for "not in" or "address not found", its timeline shows the failure avoided.
7. **Delay knock-on**: drag the day to about **15:00**. Issues shows a "can't finish: N stops would land after 17:30" card with a plan. **Apply plan** moves them and texts the customers; open one of the parcels to see it in the timeline. On **Tomorrow**, untick **Working** for MAN 3: Didsbury and Salford go to the others, and so do new uploads.
8. Let it run past **19:00**, or drag the slider to **19:05**. **Impact** shows the end-of-day summary for that one day at the top, then the separate per-year estimate. Move the **capture rate** slider.

## Business impact: how the numbers are built

Everything is labelled as an estimate on screen, with its source. Baselines come from the data (6 months, 1 Jun to 26 Nov 2026, annualised ×365/179).

| Baseline | Value | Source |
|---|---|---|
| Avoidable cost | **£148,988/yr**: overtime from delays £40.2k, failed first attempts £30.8k, SLA credits £21.3k, redelivery runs £20.4k, support handling £19.0k, returns to sender £17.4k | `waste_ledger.csv` |
| Profit | **£35,540/yr** on £871,793 revenue | `daily_pnl.csv` contribution |
| Coordination time | route build 2.09 h/day, driver check-ins 2.76, exception triage 4.52 (25.8 h/day all told) | `dispatch_activity.csv` |
| Failure rates | 8.0% good address, 17.7% vague, 24.4% wrong postcode; COD 14.6% vs prepaid 9.1%; "not in / no answer" is 53% of failures | `deliveries.csv` |
| Customer messages | 37.8 a day; 35.1% are "where is my parcel" | `customer_enquiries.csv` + the parser |

Annual estimate = baseline × addressable share × **capture rate** (slider, default 30%; the headline also shows 20–40%):

| Line | Baseline | Addressable | At 30% |
|---|---|---|---|
| Failed deliveries (failed attempts + redelivery + returns) | £68.6k | 63%: the excess failures from bad addresses (21% of failures), plus "not in / no answer" on the rest. Fixed at intake and pre-confirmed by text | ≈ £13.0k |
| Support handling | £19.0k | 35%: "where is my parcel", answered by the auto-reply and tracking link | ≈ £2.0k |
| Delays (overtime + SLA credits) | £61.5k | 25%: **assumption**, from acting on delay and breakdown texts sooner | ≈ £4.6k |
| **Cash total** | | | **≈ £19.6k/yr, about half of current profit** (£13k–£26k at 20–40%) |
| Office time | 25.8 h/day of logged coordination | per task, below | ≈ 14.1 h/day at 500 a day (49% of coordination, about 2 people's work). Worth about £69k/yr at the dispatcher rate: hiring avoided as volume grows, not cash today |

**Office time, task by task.** The cash lines use one capture rate (slider). Office time doesn't: each task gets its own share, because some the app simply does and others still need a person. The shares are assumptions about what each feature does, stated on screen next to each one; the app has never run on a real day, so nothing has measured them.

| Task (`dispatch_activity.csv`) | h/day | Share the app takes | Why |
|---|---|---|---|
| Driver check-in calls | 2.76 | 85% | drivers mark each stop in one tap or by text; quiet drivers are flagged |
| Morning route build | 2.09 | 85% | orders assigned by zone as they arrive; rota re-plans itself |
| Failed delivery admin | 1.52 | 80% | 19:00 sweep rebooks or returns automatically |
| Outbound customer callbacks | 1.28 | 75% | affected customers texted automatically |
| End-of-day reconciliation | 1.55 | 70% | one record per parcel; automatic day summary |
| Reroute decisions | 2.22 | 60% | delay plan proposes moves; a person approves |
| Exception triage | 4.52 | 50% | Issues board shows only what needs a person |
| Customer enquiries taken by dispatch | 4.55 | 35% | the "where is my parcel" share, answered by the tracking link |

Merchant queries, hub coordination and email are left as they are.

**If volume doubled (500 → 1,000 a day).** Office coordination hours follow a straight line in daily deliveries, fitted on 178 days of `dispatch_activity.csv` against `daily_pnl.csv` (15.9 h + 0.026 h per delivery, r = 0.63): about 29.0 h/day at 500 and 42.0 h/day at 1,000. The app takes on 49% of it, so people are left with 14.9 h/day at 500 and 21.5 h/day at 1,000: 7.4 h/day less than the team does today. The current team handles double the volume without a new hire. If every share were half as good, it would be 2.8 h/day over (about 0.4 of a person). The data never went above 519 a day, so 1,000 is an extrapolation.

A cross-check from the full replay: 8 failures were avoided today, about £36. Over 365 days that is roughly £13k, close to the £13.0k the annual model gives for failed deliveries at 30%.

The live counters only count what happened in this replay: a failure is "avoided" only when the data's own attempt failed (not in / no answer / address not found) **and** the customer had confirmed, named a neighbour, or had the address fixed before the attempt. Even then, only 70% are assumed to hold (deterministic per parcel). Two assumptions have no data behind them and are shown wherever they're used: **45% of texted customers reply** within about 2 hours, and **70% of those fixes hold**.

## What's real, projected and simulated

| Piece | Status |
|---|---|
| Today's orders, addresses, routes, scans, loads and outcomes up to 13:15, driver texts, customer messages | **Real** (synthetic dataset) |
| Outcomes of the 148 parcels on vans at 13:15 | **Projected** from the data's failure rates (`build_day.py`, deterministic) |
| Tomorrow's book | **Simulated**: 20 Nov replayed a week later. The data ends on 26 Nov |
| Confirm-link SMS and customer replies | **Simulated** (45% reply rate assumed). The tracking page is the real path a customer would use |
| Calls and texts from dispatchers | Logged as events, nothing is sent |
| Address check | Rule: UK postcode format, district inside our area and in the stated city, a house or flat number, no landmark wording, and the postcode found in an "address book" (every real postcode in `customers.csv`, standing in for a Royal Mail lookup). Measured against the data's labels: it flags 96% of wrong postcodes and 46% of vague addresses (it can't see a vague address that has a house number), with 0% false flags on good addresses. Orders from the data keep the data's own intake label |
| Driver assignment | **A simple rule, not route optimisation**: each zone has one owner driver per day (balanced on 4-week typical volume and van size); if the owner is full, the order goes to the least-loaded driver in the city. Stops are numbered zone by zone outward from the hub. Today's routes stay as the data built them by hand |
| Sync backend | **In the browser**: per-device outbox in `localStorage`, a shared `sr.log` key standing in for the server, `BroadcastChannel` to update other tabs. Any free backend can go behind the same interface in `js/sync.js` |
| Clock | Shared demo clock, not real time |

The data is synthetic, so customer names and full addresses are shown (the brief allows it).

## Parser hit rate (unchanged from v1)

| Measure | Result |
|---|---|
| Real driver messages mapped to a known event type | **8,913 / 8,913** |
| Distinct wordings covered | **338 / 338** |
| Hand-labelled examples from the data | **33 / 33** |
| Hand-written paraphrases not in the data | **17 / 18** (the "book holiday" miss is left in on purpose) |
| Customer messages the rules answer alone | 3,291 / 6,772; 35.1% are "where is my parcel" |

The data comes from about 30 templates, so the 100% figures mean the rules fit this data. The paraphrase set is the honest check. Anything the parser doesn't understand goes to a person.

## AI fallback for driver texts (optional)

The rules in `js/parser.js` read driver texts first: offline, free, instant. Only a text they can't read goes to **Claude Haiku 5.5**, the cheapest Claude model (about $0.0001 a text), and only when the phone is online. The call goes through a small proxy in `proxy/` (Vercel or Netlify, free tier), which holds the API key as a secret, answers only your site's origin, and caps size and rate. The website itself has no key. It only knows the proxy URL, set in `js/config.js`; empty means AI is off.

- **Parser** screen: shows "AI fallback on/off". **Try it** shows the rules' reading next to the AI's (**Ask AI**), with time and tokens.
- **Driver** screen: a text the rules mark "unknown" goes to the AI. Its events are labelled "read by AI". If the AI is off, offline, slow (over 8 s) or fails, the text goes to a person, as before.

Setup: `proxy/README.md`.

## Deploy (GitHub Pages)

This folder is the whole site. It's static: no build step, and data is loaded from `data/`. Push it to a GitHub repo, then go to Settings → Pages → Build and deployment → Deploy from a branch → `main` / root. `.nojekyll` makes Pages serve the files as they are. **Offline:** on the first visit, `sw.js` (a service worker) saves the page, scripts and data on the device. After that, the app opens and runs with no signal, reloads included, and driver actions queue until the phone is back online. It loads from the network first, so new versions show up straight away; after 3 s without an answer it uses the saved copy. When you bump the `?v=` stamps, bump `V` in `sw.js` too. `serve.py` is only for local use.

## Fleet: all vans (data change, 27 Nov)

The generated data first had three two-wheelers (V-102 MAN 2, V-105 LDS 1, V-108 BHM 1) with a capacity of 45, yet they averaged 49 stops a day (up to 143) with the same parcel weights as the vans. That isn't realistic, so they are now **small electric vans** like V-103/106/109: capacity 180, £0.11/km running, nightly depot charging. The change was made in `../data/` and carried through every file that depends on it:
- `vehicles.csv`;
- `driver_shifts.csv` vehicle running (km × £0.11);
- `deliveries.csv` attempt cost (+ km × £0.03), redelivery cost (attempt × 1.05) and margin;
- `daily_pnl.csv` totals, contribution and margin %;
- `waste_ledger.csv` (failed attempts, redelivery runs);
- `fuel_purchases.csv` (petrol fill-ups replaced by nightly kWh charges, IDs renumbered);
- `cost_model.csv` (two-wheeler and petrol rows removed);
- `today_snapshot.json`.

Only those vehicles' rows changed. Profit is now £35,540/yr (was £37,950), because a van costs more per km than a bike. `dashboard_data/` was not rebuilt.

## Files

```
index.html               shell, nav, day clock controls
css/app.css              one stylesheet, light and dark
js/app.js                router, clock bar, all click/change handlers
js/state.js              derive(day, events, now): every parcel's timeline, stage, ETA, exceptions, impact counters
js/rules.js              address check, zone → driver rule, default windows, CSV parser
js/sync.js               per-device outbox, the in-browser "server", the shared day clock
js/ctx.js                shared UI state and helpers
js/views_ops.js          Parcels, parcel detail, Intake, Zones, Tomorrow
scripts/make_sim_orders.py  builds data/sim_day_orders.csv (420 orders for today)
scripts/build_history.py    builds data/history.json for Performance
scripts/build_address_book.py  builds data/address_book.json (place types, door times)
test/address_class_test.mjs  scores the place-type rules against customers.csv
js/perf.js               Performance screen
js/views_v1.js           Driver, Issues, Customer, Parser (from v1)
js/impact.js             the impact model and tab
js/parser.js             driver-message and customer-intent rules
scripts/build_day.py     CSVs -> data/day.json (+ the sample merchant file)
data/sample_merchant_orders.csv   41-row merchant upload for the demo
test/parser_test.mjs     hit rates -> data/parser_report.json; test/gold.json is the labelled set
docs/screenshots/        v2 screens; docs/screenshots/v1/ the v1 loop
```

## Rough edges

- Outcomes after 13:15 and tomorrow's book are projected or simulated (see above); customer replies to texts are simulated.
- Reassigning a parcel that is already on a van keeps the data's delivery time. The ETA allows 45 min for the hand-over, but outcomes for real-data parcels still follow the data, including stops on a van reported broken down.
- At-risk is noisy around midday (90+ stops, because the data has drivers 60–90 minutes down). It should be ranked by consequence (express, SLA credit).
- Today's tab in Zones shows the owner rule for new orders, but today's existing routes come from the data, so "owner" and "who has most parcels" can differ.
- The zone rule overflows when an owner is full: by the end of the day, MAN 1 (55 stops) spills a few Trafford Park and Didsbury orders to MAN 4. That's on purpose, but a real version would rebalance the zones rather than split them.
- The end-of-day sweep runs at 19:00, but tomorrow's orders keep arriving until about 22:00 in the data, so Tomorrow at 19:30 shows about 390 of a typical 470.
- One driver text holding two asks still makes two cards.
- No service worker yet, so a cold page load needs a connection. Actions taken after it loads survive going offline.
- All state is in one browser profile until a real backend is plugged in.
