# Handoff: DailyMealBox bug sheet fixes (2026-12-14)

Source: `C:\Users\Abcom\Downloads\Dailymealbox bug sheet  .xlsx` (sheet 1 = `#N`, second "NEW" list = `N#N`).
Production testing was done inside a mobile **app wrapper** (Android WebView, `flutter_inappwebview`), so always
think about WebView behaviour (keyboard, blob downloads, geolocation permission, `file://` origin).

Nothing is committed. All changes are in the working tree (`git status`). The owner wants a real-world fix for each bug,
verified by testing; some items marked "new" are old and may already be fixed: verify before changing.

---

## 1. Safety rules (read first)

- **Malware history:** this PC and the GitHub repos were infected several times (marker `8-7212`, files `Backend/api.js`
  or `Backend/init` / `Frontend/init`, `node api.js &&` / `node init &&` in package.json scripts, long one-line payload
  in `Frontend/vite.config.js`, C2 `95.135.181.*`). Before running or pulling: check package.json scripts, vite.config.js,
  no `init` / `api.js` files. Never `git pull` blindly; never run `npm start/dev` if anything looks off. The working tree was
  clean on 2026-12-14. `%LOCALAPPDATA%\Microsoft\TypeScript\5.9\1.js` (2026-12-09) is a failed download of the stage-2
  implant: tell the owner, do not run it.
- **`Backend/.env` points at the Atlas DB that PRODUCTION uses** (db `test`). The owner approved testing on it. Production
  cron jobs run against it too.
- **Always start the local backend with `DISABLE_BACKGROUND_JOBS=true`** (new switch in `Backend/server.js`, ignored in
  production): it skips startup migrations/seeding and all scheduled jobs so a dev server never runs payments/settlement/
  reminder jobs next to production.
- Never print `.env` values.

## 2. How I ran and tested

```bash
# backend (port 5055, Atlas, jobs off)
cd Backend && PORT=5055 DISABLE_BACKGROUND_JOBS=true REDIS_ENABLED=false BULLMQ_ENABLED=false node server.js
# frontend (port 5180)
cd Frontend && VITE_API_BASE_URL=http://localhost:5055/api/v1 VITE_BACKEND_PROXY_TARGET=http://localhost:5055 npx vite --port 5180 --strictPort --host 127.0.0.1
```

- `node` (not nodemon): restart the backend after every backend change.
- OTP is `123456` in this env (`USE_DEFAULT_OTP=true`). Phones are digits only, e.g. `919990001111`.
- Git Bash rewrites `/food/...` arguments into `C:/Program Files/Git/...` → use `MSYS_NO_PATHCONV=1`.
- Browser testing: Playwright (`playwright-core@1.57`, Chromium at `%LOCALAPPDATA%/ms-playwright/chromium-1243`), 390×844
  with an Android WebView user agent. Tokens are injected into localStorage: `user_accessToken`/`user_user`,
  `restaurant_accessToken`/`restaurant_user`, `delivery_accessToken`/`delivery_user`, `admin_accessToken`/`admin_user`,
  `office_token`. (I minted 12h JWTs locally with the access secret for the existing admin/vendor/driver.)
- Payments: Stripe **test** mode for India (card 4242 4242 4242 4242, any future expiry, any CVC). Card inputs are inside the
  Stripe iframe whose URL contains `elements-inner-habanero`. Locally no webhook arrives: open
  `/payment/return?tx=<publicId>&t=<statusToken>` on the frontend to make the server sync with Stripe.
- `API_PUBLIC_URL` in `.env` is `http://localhost:5000`; signed links (invoices) use it.
- Backend tests use a local MongoDB (not Atlas):
  `"C:/Program Files/MongoDB/Server/7.0/bin/mongod" --dbpath <dir> --port 27099 --replSet rs0` then once `rs.initiate`,
  and `AMENDMENT_TEST_MONGO_URI=mongodb://127.0.0.1:27099 node --test --test-force-exit tests/<file>.test.mjs`.
  Full suite was green after my changes (all 34 files; hubs/slotFee/pantryCrossZone/loyalty tests were updated on purpose).
- `npx vite build` compiles cleanly (dist is git-ignored).

### Test data I created on Atlas (all prefixed TEST — delete when done)
- Customers: `919990001111` "TEST Claude Customer" (Indore address, paid weekly subscription DMB-SUB-381823227, pantry
  order PO-57Y99G, 3 complaints, wallet +100 referral), `919990002222` (GDPR deletion request), `919990003333`,
  `919990004444`, `489990005555` (referral signups).
- Vendor: "TEST Claude Pantry" (pantry_shop, phone 919990006666, approved) + item "TEST Basmati Rice 1kg" (approved).
- Office: account `test-claude-office@example.com` / `TestOffice#2026`, company "TEST Claude Office Sp. z o.o." (approved,
  map pin set), employee "TEST Emp One" `919990008888` with a paid office subscription (DMB-SUB-225289445) at "Test kitchen".
- Stripe test payments: PAY-4FCDA6DE20A2, PAY-4908C578D022, PAY-032367B28B2F (+ two abandoned pantry attempts).

---

## 3. Done (code changed; verified as noted)

**Cross-app**
- #31 #110 #153 N#11 footer above keyboard: `shared/hooks/useKeyboardOpen.js` rewritten. In a WebView the whole window
  shrinks, so the old visualViewport-vs-innerHeight check never fired. Now compares to the full height seen before focus;
  a focused text field on touch devices counts as open. (Code only; check on a real phone.)
- `shared/payments/money.js`: with no scope, `useMoney()` uses the signed-in vendor / driver zone / customer zone, so
  Indian accounts see ₹ instead of PLN (vendor menu, pantry order cards, etc.).
- N#3 N#4 N#5 / #114: `Frontend/index.html` title was "Rogas" + Vite icon and a blank page before JS. Now: title
  DailyMealBox, cached admin favicon/name/logo applied before the bundle loads, branded boot background. `public/logo.png`
  is another brand ("Indian Bite") and `public/favicon.ico` is not a valid image: do not use them. The remaining black/white
  double splash and the "Rogas" splash after install come from the **native wrapper** (owner said: do not touch the wrapper,
  just report it).

**Customer app**
- #143 reward points: now REAL one-time rewards (owner decision): ACM-190 fields `welcomeBonusPoints` 50,
  `profileCompletePoints` 25 (name+email+DOB), `firstSubscriptionPoints` 100 (0 = off). `awardMilestonePoints` in
  `loyalty.service.js`, hooked in auth signup, profile update, `activateSubscription` (not office). Home card shows the
  milestones; admin Loyalty page labels them. Tests added.
- #144 DOB: no future dates (input max + zod refine in `userProfileUpdate.dto.js`).
- #146 referral: server credited only users without a name (named signups never credited; nameless old accounts re-credited on
  every login). Now credits accounts created in that signup. Card shows the admin reward (was hardcoded "PLN 15", setting is
  50), hidden when off, WebView-safe copy, `VITE_PUBLIC_APP_URL` used when origin is `file://`. Verified via browser signup.
- #147 delete account: works as a 30-day GDPR request (owner decision: keep it). Profile now shows "deletion requested, by <date>".
- #63 #145 #64 complaints: an order typed by number failed ("orderId required"), and another customer's order ID was accepted.
  `supportTicket.controller.js` now resolves the customer's own daily/single/pantry/food orders by ID or number and stores
  `orderNumber`. The form picks from recent orders; the read-only order line replaces the disabled dropdown. Customer sees
  `complaintRef` (C-XXXX) like admin.
- #65 / #157: admin complaint status box has "send this note to the customer/vendor/driver as a reply" (internal by default).
- #112 #113 #131 #135 pantry checkout rewritten (`PantryCheckoutScreen.jsx`): saved address book (was a map pin with fake
  'City','State','000000'), server quote endpoint `POST /dmb/pantry-orders/quote` (same pricing as checkout), customer note
  (`customerNote` on PantryOrder, shown to vendor), slots from admin settings, a default-schedule section. Verified in the
  browser and with a Stripe test payment.
- N#13 abandoned payment removed the delivery fee/VAT: unpaid `pending_payment` checkouts counted as "existing delivery" in
  `deliveryBundling.js`. Now only paid/committed orders cover a slot.
- N#12 current location: `enableHighAccuracy`, the street is replaced on a new pin, clearer errors. (The wrapper must grant
  geolocation permission.)
- #62 tracker: delivered stage added; driver hidden by ACM-134 no longer shows "Driver not assigned".
- #54 invoice seller now from admin Business Settings. #67 invoice download: raw `fetch` (no token refresh) + blob download
  (ignored in WebView) → new `GET /food/user/invoices/:id/link` (15-minute signed link) + `amendment/invoiceDownload.js`.
- #97 single meal today: the server defaulted to the first slot even when its ordering had closed; now the first open slot.
- #117 wallet: card payments shown in history (`GET /payments/mine`), fake "2% cashback" promo removed.
- #115 #118 pantry orders: per-delivery list with status, breakdown, shop currency.
- #111 like pantry item: favourites (`favoritePantryItems` on user, `/food/user/favorites/pantry`), heart + Favourites chip.
- Verified already fixed: #51 #52 #53 #55.

**Vendor app**
- #103 pantry menu after approval: `PantryMenuManager` loads its own list; the App data effect depends on `vendorType` too.
- Vendor home (`HomeDashboard.jsx`): crashed for pantry shops (`profile.name.split`), "Good morning" hardcoded (#126),
  "~19" expected (#107), stats only for meals (#106), fake banners removed, no portions/ingredient tools for pantry shops (#108),
  button row wraps (#127), the meal-batch "Resend" is hidden for pantry shops (#128; pantry has per-slot resend on the order card).
- #116 vendor push on a paid pantry order (`payments/purposes/pantry.purpose.js`). #119 per-slot Mark Ready already exists
  on the pantry order card; slot names shown.
- #150 bank details required for withdrawal (driver + vendor), server side.

**Delivery app**
- #148 bell opens Notifications (fake red dot removed). #152 empty gap on Bank/Docs/Withdrawals pages.
- #151 document upload: the server ignored document files while the app said "updated"; now saved + admins notified; Docs page
  reads the stored URLs; profile cache cleared after upload.
- #120 Partner ID shown on profile. #121 bonus push had a corrupted emoji + fixed ₹ (fixed 8 push titles in
  `admin.service.js`). #122 bonuses per period in dashboard stats, highlighted on Earn; "Today's total" no longer shows
  wallet balance. #149 info icon works (the automated payout card no longer exists).
- N#6 stock photo flash: initial stats use the cached driver photo, server no longer returns a stock image.
- #93 "Deliver this next" on each upcoming delivery stop. #56 #57 already fixed. #134 #136 gone with the Razorpay removal.
- N#2: the login remembers the last country across logout (default still +48; see open questions).

**Admin**
- N#1 N#8 sidebar counts for vendor/driver join requests now match by page path (labels had been renamed).
- No-driver pickup alert now links to Driver Assignments.

**Office** (all 12)
- #73 verified end to end (company pin → quote → Stripe → employee subscription active → vendor orders).
- #74 fake "Curation Period" alert replaced by a real to-do panel. #75 data refreshes on tab focus. #70 modal scroll lock.
- #79 plans the vendor cannot deliver are hidden. #80 darker button. Pantry shops no longer listed as meal vendors.
- Verified already fixed: #69 #71 #72 #76 #77 #78 (duplicate phone → 409 PHONE_TAKEN).

**By design (explain to the owner, no code change)**
- #81 #109 a driver receives meal/pantry pickups only if an admin assigned them to that zone × slot on the Driver Assignments
  board (decided 2026-10-16). Otherwise a critical admin alert is raised. Verified: marking a pantry bag ready without an
  assigned driver raised "No driver for pickup … Assign a driver".

---

## 4. Remaining (not started / not verified)

- **Vendor:** #47 three "mark all ready" buttons, #61 wrong home earning, #100 hot/cold label reminder not in vendor app,
  #129 mark as ready slow, #156 one-time order shows items not in menu, #158 support ticket details, #160 completed
  withdrawal history, #161 unable to create new plan, #163 medical specialisms "send application", N#7 phone lost after
  opening terms, N#9 after approval opens login instead of dashboard.
- **Delivery:** #58 slide to accept, #59 back from Navigate → "no routes found", #60 manifest box count, #130 pantry shop
  location at pickup, #132 dropoff shows coordinates not address, #137 order request only on home page, #155 ride transfer.
- **Admin:** #48 transaction report, #49 #50 subscriber details (slots, total meals, delivery log dates), #82 dashboard
  numbers, #83 alerts "clear all", #84 "earned today" → "total earning", #85 dashboard filter, #86 #87 vendor export print
  (cuisine column, "all inactive"), #88 / N#10 add-vendor form should match vendor registration, #89 menu PDF fails, #90
  action column heading colour, #91 #92 delivery slots add/activate, #94 extra sign, #95 #96 #98 holidays (all cities,
  alignment, delete), #99 settlement statements view/download, #101 join-request filters, #102 placeholder, #105 food
  approval variants, #123 bonus PDF "?" before amount (₹ not in the PDF font: use the currency code), #124 cash-limit
  transactions, #125 delivery support tickets, #138–#141 order management / manual order entry, #142 remove restaurant
  add-ons, #154 driver unavailability reports, #162 vendor meal-unavailability reports.
- i18n: new UI strings were added; run `cd Frontend && npm run i18n:extract`, then translate the delta with
  `Backend/scripts/i18n-seed.mjs` (see the i18n workflow notes).

## 5. Open questions for the owner

1. #66 #68 change plan: current rule (client amendment "Gap S"): same-length change and upgrade start when the current period
   ends and cost the full new plan; downgrade / switch maker start next Monday and unused days go to the wallet. Example:
   weekly → monthly upgrade starts 21 Dec for ₹3,282. The tester wants "from tomorrow with a correct amount" (prorated). Which rule?
2. #133 the driver can complete a delivery with EITHER the customer PIN or a photo. Keep the photo option, or require the PIN?
3. N#2 driver login default country: +48 (Poland, the main market), +91, or the platform default?
4. Production `.env`: in October `API_PUBLIC_URL`/`FRONTEND_URL` pointed to localhost and `USE_DEFAULT_OTP=true`; fix before go-live.
