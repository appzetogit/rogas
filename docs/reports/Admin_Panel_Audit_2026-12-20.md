# Admin panel audit — 2026-12-20

Read-only check of every admin page through the UI (logged in as Super Admin, every save request blocked so nothing was changed), plus the code and database behind each page.

- **178 pages** opened (every route in the admin router), screenshot + API calls + errors recorded.
- **97** are in the sidebar, **81** are reachable only by typing the URL (most are leftovers of the original food-delivery template).
- **24 more page files** are not used by any route at all (dead code).
- Database check: the old food-order system is empty (`food_orders` 0, `food_transactions` 0); all real orders live in DailyMealBox (`dmb_daily_orders` 107, `dmb_subscriptions` 20).

Verdicts: **Keep** · **Merge** (fold into another page as a tab) · **Remove** (page, route, sidebar entry, and backend code only it uses) · **Replace** (wrong system — needs the right page instead).

---

## 1. Broken or wrong (data / behaviour)

| # | Page | Problem |
|---|---|---|
| 1 | Coupons & Offers | Edits the **old** `food_offers` store. DailyMealBox checkout validates codes against `dmb_coupons`, which has **no admin page** — coupons created here never work at checkout. |
| 2 | Terms / Privacy / About (sidebar) vs Legal documents | Two legal systems. Apps **show** the old page texts, but checkout makes customers **accept** the versioned DMB legal documents — what people read is not what they accept. |
| 3 | Banners (+ promotional banner, hero banners, ads, app-intro ads) | The DailyMealBox customer app shows **no banners at all**; these pages have no effect. Hero-banner page also fails (404). |
| 4 | All Vendors | Pantry shops and the catering vendor are labelled **"RESTAURANT"** (data says `pantry_shop` / `catering`). No type filter. |
| 5 | All / Delivered / Cancelled orders | Every order shows **"No items found"**, every time shows **05:30 AM** (a date shown as a time in India time), OTP always "--". |
| 6 | Dashboard | "**+12% last month**" is hard-coded text. Revenue MTD = **PLN 0.00** because it counts only online payments (not cash-on-delivery or office invoices), while Subscribers shows PLN 26,029. 7-day chart empty. |
| 7 | Vendor Earnings | API **500 error** — page shows 0 vendors and PLN 0.00. |
| 8 | Delivery Earnings vs Delivery Boy Wallet | Totals disagree (PLN 300 vs PLN 200) for the same drivers. |
| 9 | Driver pay | Two pay systems: "Driver Rates & Promotions" (DMB, **0 rates set**) falls back to "Driver Pay per Order" (old settings, 50). Plus "Bonus", "Earning Addon", "Earning Addon History" and the hidden "Delivery Boy Commission" — five places for driver money. |
| 10 | Manual Order Entry | Creates **old-style food orders** that vendors and drivers never see (found in the flow test). PRD wants manual entry through the DailyMealBox quote. |
| 11 | Reports: Transaction, Order, Restaurant, Tax, Feedback Experience | Built on the empty old order/transaction tables — they can only ever show nothing. Tax and Restaurant reports show **₹**. |
| 12 | Hard-coded currency | **Rs / ₹** on Food Approval, Restaurant Report, Tax Report, Office Payments. "PLN100.00" without space on driver pages. |
| 13 | Customers | Many rows **"Unnamed / NA"** (accounts without a name); right column cut off. |
| 14 | Add Fund (hidden page) | Customer list shows fake **"Jane Doe", "John Doe"**. |
| 15 | Business setup | Default region **India** on an EU platform. |
| 16 | Backend | Two `KitchenPartner` models with the same name (`models/KitchenPartner.js` and `dailymealbox/vendor/kitchenPartner.model.js`) — whichever loads first wins. |
| 17 | Page meta data (hidden) | Crashes: `Input is not defined`. |
| 18 | VAT report (hidden) | Just shows the Financial Overview page again. |

## 2. UI / visual issues

- **Colours are inconsistent:** primary buttons are green on some pages, **blue** (Bonus, Delivery slots), **indigo/purple** (Driver rates, Delivery slots "Add slot"), **orange** (Add Vendor — orange text on orange, hard to read; Zone ranking header). The header logo text turns **red** on some pages (Delivery slots, Bonus, Driver rates) and is dark on others.
- **Duplicate titles:** "Vendors List" header card + "Vendors List" table title.
- **Tables cut off on the right** (Vendors "Download" column, Customers last column).
- **Template leftovers:** language tabs Bengali / Arabic / Spanish ("espa�ol" garbled) on Banners and Cashback instead of your Polish / German / Russian / Ukrainian; "Restaurant" wording everywhere for vendors; "Delivery Boy" wording; "Camapign" typo.
- Test data in settings (slot "tea" delivery window 12:00 PM – 12:12 AM, Lunch 1:09–1:49 PM) — data, not code.

## 3. Duplicates to merge

| Group | Today (separate pages) | Proposed |
|---|---|---|
| Vendors | All Vendors · Vendor Request · Kitchen Partners · Home Cooks · Medical Specialisms · Eco Packaging · Hot/Cold Labels · Review Replies · Preferred Delivery Partners · Vendor Service · hidden Join Request / Reviews / Complaints | **One Vendors page**, tabs by type: All · Home cook · Cloud kitchen · Restaurant · Catering · Pantry shop · Kitchen partners · Requests (registrations + zone changes) · Compliance · Reviews |
| Drivers | Deliveryman List · New Join Request · Reviews · Shift Requests · Attendance · Delivery Service (unavailability) | **One Drivers page**: List · Join requests · Shift requests · Unavailability · Attendance · Reviews |
| Driver pay | Rates & Promotions · Pay per Order · Bonus · Earning Addon · Earning Addon History · (hidden) Delivery Boy Commission | **One Driver pay page** |
| Driver money | Delivery Earnings · Delivery Boy Wallet · Delivery Withdrawals | **One Driver payouts page** |
| Cash | Delivery Cash Limit · Cash on Delivery · Cash Limit Settlement | **One Cash on delivery page** |
| Vendor money | Vendor Earnings · Vendor Withdrawals · Settlement Statements | **One Vendor payouts page** |
| Orders | Today's Orders · All · Delivered · Cancelled · Refunded · Subscribers | **One Orders page** (tabs) + Subscriptions |
| Customers | Customers · Customer Wallets · User Feedback · Bad-Debt · Segments · GDPR | **One Customers page** (tabs) |
| Support | Complaint Inbox · Delivery Support Tickets · Delivery Emergency Help · Customer Service (refunds) · hidden Support Tickets | **One Support page** (tabs) |
| Office | Office Approvals · Approved Offices · Office Payments | **One Office page** (tabs) |
| Legal | Legal Documents · Terms · Privacy · About Us | **Legal documents** only (apps switched to it); About Us kept as content |
| Staff | Roles & Permissions · Employees | **One page** (tabs) |

## 4. Remove (page + route + sidebar + backend code only they use)

**From the sidebar (no effect / wrong system):** Manual Order Entry (until rebuilt on DMB), Transaction Report, Order Report, Restaurant Report, Tax Report, Feedback Experience, Banners (until the app shows banners), Coupons & Offers page (replaced by a DMB coupons page).

**Hidden template pages (81 found, keep only the 7 still linked/needed):**
Point of sale · status-monitor · orders/scheduled · pending · accepted · processing · food-on-the-way · restaurant-cancelled · payment-failed · offline-payments · order-detect-delivery · order-refunds/new · restaurants/joining-request · restaurants/complaints · restaurants/reviews · restaurants/bulk-import · restaurants/bulk-export · fee-settings (replaced by Fee Management) · food/list · addons · campaigns/basic · campaigns/food · cashback · advertisement (3 pages) · promotional-banner · safety-emergency-reports · chattings · wallet/bonus · wallet/add-fund · delivery-boy-commission · subscribed-mail-list · expense-report · disbursement reports (2) · order-report/campaign · restaurant-vat-report · withdraw-method · email-template · login-setup · gallery · fcm-index · shipping / refund / cancellation policy · react-registration · 3rd-party configurations (6) · app-web-settings · landing-page settings (2) · page-meta-data · notification-channels · clean-database · react-site · addon-activation · app-intro-ads · hero-banner-management · vat-report · feature-toggles (replaced by ACM) · ota-config · environments · fleet (4 pages) · integrations (old; ACM Integrations kept) · taxi/* · quick-commerce/*

**Kept although hidden:** Profile, Settings, Notifications, Add Vendor, Add Driver, Add Employee, Audit logs (PRD requires an audit log — will be added to System).

**Dead files (no route at all, 24):** PantryDeliveryFee, dispatch/OngoingOrders, dispatch/SearchingDeliveryMan, orders/AcceptedOrders, DineInOrders, FoodOnTheWayOrders, OfflinePayments, OrdersAll, PendingOrders, ProcessingOrders, ScheduledOrders, PlaceholderPage, reports/CustomerWalletReport, FoodReport, SubscriptionReport, RestaurantCommission, settings/CreateTaxes, SetupTaxes, SubscriberList, SubscriptionPackages, SubscriptionSettings, SubscriptionOrders, transactions/CollectCash, DeliveryManPayments.

## 5. Proposed sidebar

| Group | Pages |
|---|---|
| Overview | Dashboard · Live operations map · Alerts |
| Orders | Orders (Today · All · Delivered · Cancelled · Refunded) · Subscriptions · Credit notes |
| Vendors | Vendors (type tabs + Requests · Kitchen partners · Compliance · Reviews) · Pantry catalog (items, categories, item approval, bulk upload) · Live stock · Pantry returns |
| Drivers | Drivers · Dispatch (assignments, hubs) · Driver pay · Driver payouts |
| Customers | Customers (List · Wallets · Bad debt · Segments · GDPR · Feedback) |
| Office (B2B) | Office (Approvals · Offices · Payments) |
| Support | Support (Complaints · Driver tickets · Emergency help · Refund requests) |
| Money | Fee management · Financial overview · Vendor payouts · Cash on delivery · Payment providers |
| Zones & delivery | Cities & zones · Zone ranking · Delivery slots · Holidays |
| Marketing | Coupons (DMB) · Referrals · Reward points · Broadcast · Growth · Expansion demand |
| Content | Legal documents · About us · Languages · Translations · Email |
| System | Admin controls (ACM) · Scheduled jobs · Roles & employees · Audit log · Security · Integrations · Business setup · Theme · Developer |

## 6. Needs a decision before building

1. **Coupons:** build the missing DailyMealBox coupons admin page (the backend already exists) — recommended.
2. **Banners:** remove all banner pages now, or keep one and add banners to the customer app.
3. **Manual order entry:** remove now; rebuild on the DailyMealBox quote later (PRD §16.3).
4. **Reports:** remove the empty old reports; a DailyMealBox VAT report (PRD §16.9) can be built later.
5. **Driver pay:** keep "Driver Rates & Promotions" as the one system (with a base rate instead of the old 50 fallback) and retire Bonus / Earning Addon / Pay per Order.
