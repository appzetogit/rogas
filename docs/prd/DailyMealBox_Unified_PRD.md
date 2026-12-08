# DailyMealBox — Unified Product Requirements Document

| | |
|---|---|
| Document | Unified PRD — single source of truth (replaces Parts 1–3, Admin Controls Matrix, Master Amendment 1, Amendment v2 Extra + Addenda 1–6) |
| Version | 1.0 |
| Date | 13 Nov 2026 |
| Product | Subscription-first home-meal delivery platform (working name **DailyMealBox** — rename freely) |
| Delivery | One responsive web application (mobile + desktop). Customer, Vendor and Driver panels are later wrapped in Flutter apps through the JS↔Flutter bridge defined in §5 |
| Markets | Multi-country from day 1: Poland (PLN), Germany (EUR), France (EUR). More countries are added from the Admin panel without code changes |
| Panels | Public website · Customer · Vendor · Driver · Office (B2B) · Admin |


## Contents

0. How to use this document · 1. Product summary · 2. Scope decisions · 3. Users, roles, panels, auth · 4. Architecture and cross-cutting requirements · 5. Flutter wrapper bridge · 6. Domain model and state machines · 7. Locations and logistics · 8. Money engine (pricing, payments, COD, wallet, VAT, invoices, discounts, refunds, tips) · 9. Subscription engine · 10. Extras (add-ons) · 11. Select, deals, featured · 12. Customer panel and public website · 13. Vendor panel · 14. Driver panel and dispatch · 15. Office (B2B) panel · 16. Admin panel · 17. Growth module · 18. Ratings and reviews · 19. Support, refunds, GDPR, legal · 20. Notifications · 21. Settings registry · 22. Scheduled jobs · 23. Cross-panel sync matrix and E2E flows · 24. Non-functional requirements · 25. Build order · Appendix A Removed · Appendix B Conflicts merged · Appendix C Added · Appendix D To confirm
---

## 0. How to use this document (instructions for the builder)

You are building a brand-new product from an empty repository. Treat this document as the complete specification and as your build prompt.

1. **Build everything in this document, and nothing that contradicts it.** If something is not described here, it is out of scope. Appendix A lists what was deliberately removed.
2. **Every feature is end-to-end.** A feature is done only when every panel it touches is done: customer UI, vendor UI, driver UI, admin UI and controls, notifications, jobs, money flows and reports. §23 (Sync Matrix) lists the touchpoints for each feature. Do not ship a setting that has no visible effect, or a customer option that has no admin control or operational handling.
3. **One setting, one meaning.** All configurable behaviour lives in the Settings Registry (§21). A setting is read from a single place and affects all panels at once. There are no duplicate toggles (for example, there is exactly one COD switch per city, and it drives customer checkout, driver cash collection and finance together).
4. **Disabled means hidden.** When a setting turns a feature off, customers never see it (no greyed-out buttons). Vendors and drivers see a short notice only where an existing workflow changed.
5. **Server is the authority.** Prices, cutoffs, eligibility, availability, PINs and permissions are computed and validated on the server. The UI only displays what the API returns.
6. **Everything is multi-country.** Currency, tax rates, languages, payment providers, holidays, legal texts, invoice numbering and vendor legal statuses come from country configuration. Never hard-code a country, currency or VAT rate.
7. **Each feature section uses this format:**
   - **What** — what the feature is and why it exists.
   - **Rules** — exact behaviour you must implement.
   - **Settings** — keys from §21 that control it.
   - **Done when** — acceptance checks.

---

## 1. Product summary

DailyMealBox connects **customers** who want recurring home-style meals with **vendors** (home cooks, cloud kitchens, restaurants, caterers) in their delivery zone. The platform handles ordering, scheduling, payment, routing and delivery through **platform drivers**.

The core product is the **meal subscription**. A customer picks a plan, delivery days and a time slot, and meals arrive automatically. They control everything from a calendar: skip, pause, swap a dish, change address, add extras. One-time meals ("Select"), deals and B2B office accounts sit around the subscription core.

### 1.1 Product principles

| # | Principle | What it means in the build |
|---|---|---|
| P1 | Subscription first | The customer app is a control panel for recurring meals, not a marketplace feed. Home always shows the next delivery. |
| P2 | 3-tap rule | Any critical customer action (skip, pause, swap, track, add extra, cancel) is reachable in ≤3 taps from Home. Cancel is ≤2 taps (EU consumer law). |
| P3 | Cutoff is law | Every delivery has a cutoff. Before it, the customer can change anything. After it, the delivery is locked and goes to production. |
| P4 | Vendors cook, platform delivers | Vendors never deliver. They prepare, mark ready and hand over to a platform driver with a collection PIN. |
| P5 | Privacy by default | Vendors and drivers see a customer alias ("Anna K."), never full name or phone. Drivers see the full address only while navigating to that stop. Calls go through masked numbers. |
| P6 | Transparent money | Customers see one final price including VAT. Vendors see commission and net payout. Drivers see per-delivery pay, tips (100% theirs) and cash held. |
| P7 | Admin-configurable, never admin-broken | Admin can tune behaviour, but the system blocks configurations that break flows (for example, a slot without a driver shift, or disabling the last login method). |
| P8 | Mobile-first, desktop-complete | Customer, Vendor and Driver panels are designed for phones first. Admin and Office are designed for desktop first. All panels work at every width from 360 px up. |

### 1.2 Glossary (short)

| Term | Meaning |
|---|---|
| Country / City / Zone | Configuration hierarchy. A zone is a GeoJSON polygon inside a city. Vendors serve zones. Customer addresses resolve to exactly one zone. |
| Slot | Admin-defined delivery window in a city (for example, "Lunch 12:00–14:00"). Each slot is linked to exactly one driver shift. |
| Plan | A vendor's sellable meal product (for example, "Keto Lunch — 1,800 kcal"), with a price per delivery and a dated menu. |
| Delivery | One materialised drop-off for one date and slot at one address. It may contain several boxes (meal, family sets, extras). Each delivery has its own cutoff and status. |
| Extra (add-on) | A small vendor item added to a delivery (for example, "2 extra roti", "extra sabzi", "dessert"). |
| Select order | A one-time order with no subscription. |
| Batch | The group of deliveries one driver collects from one vendor at one pickup time. Batches are verified by a collection PIN. |
| COD | Cash on delivery, collected by the driver. |
| Wallet | Customer credit balance in the country's currency. |
| Small seller | A home cook selling under a country's unregistered small-activity regime (in Poland, *działalność nierejestrowana*). |

---

## 2. Scope decisions (summary)

| Topic | Decision |
|---|---|
| Platform | One web app (SPA or SSR) with role-based panels. Customer, Vendor and Driver are installable as PWAs now and wrapped in Flutter later (§5). Admin and Office are web only. No native code in this project except the bridge contract. |
| Markets | PL, DE and FR live at launch. Per-country currency, VAT, payment providers, languages (EN, PL, DE, FR), holidays, legal texts, invoice series and e-invoicing channel. |
| Payments | Poland: Przelewy24 (cards with tokenisation for renewals, BLIK, bank transfer). Germany and France: Stripe (cards, Apple Pay, Google Pay, SEPA Direct Debit). Every country: wallet and COD (where enabled). B2B: postpaid invoice. |
| COD | Allowed for Select orders, extras **and subscriptions**. Subscriptions on COD are paid per delivery, in cash at the door (§8.6). |
| Delivery workforce | Platform drivers, contracted and paid directly by the platform. There are no fleet-partner companies. |
| Modules included | Subscriptions (single-maker, Smart Rotation, Family Box), extras, Select, deals (flash deals, surprise boxes), featured listings, B2B Office, Growth (loyalty, referral, gift subscriptions, trial, coupons, AI recommendations, churn prevention), badges and certifications (eco packaging, dietitian-certified plans), ratings and reviews, support and refunds, legal CMS, GDPR. |
| Modules removed | Organic Pantry / Shop Partners, fleet partners and the Fleet portal, OTA / Remote Config infrastructure, and more. The full list with reasons is in Appendix A. |

---

## 3. Users, roles, panels and authentication

### 3.1 Panels and URL map

| Panel | Base path | Primary device | Wrapped in Flutter later | Users |
|---|---|---|---|---|
| Public website | `/` | All | No (wrapper opens `/app`) | Visitors: landing, how it works, cities, vendor/driver recruitment, legal pages, help centre, gift redemption |
| Customer | `/app` | Mobile | Yes — "DailyMealBox" app | Customers, B2B employees |
| Vendor | `/vendor` | Mobile + tablet | Yes — "DailyMealBox Kitchen" app | Vendor owners and their staff |
| Driver | `/driver` | Mobile (dark theme) | Yes — "DailyMealBox Driver" app | Drivers |
| Office | `/office` | Desktop | No | B2B office managers |
| Admin | `/admin` | Desktop | No | Platform staff (§3.3) |

One **identity** (verified phone and/or email) can hold several roles. For example, a vendor can also be a customer, and an office manager is usually also an employee-customer. A role switcher appears in the profile menu when an identity has more than one role. Each Flutter app opens only its own panel. If a user opens the wrong panel inside a wrapper, show "Open this in the [X] app" with a store link.

### 3.2 Authentication

| Who | Methods | Rules |
|---|---|---|
| Customer | Phone OTP (SMS), email magic link or email + password, Google, Apple | Each method can be switched on or off. **Safety lock:** the system refuses to disable a method if it would leave zero customer login methods enabled in a city. Phone must be verified before the first order (needed for delivery and COD). |
| B2B employee | Same as customer. Joins by accepting an invitation email from their office manager. | The invitation links the identity to the company. |
| Office manager | Email + password. TOTP 2FA optional (strongly suggested). | Available only after the company application is approved. |
| Vendor | Phone OTP. Optional email + password for desktop. | Vendor staff accounts: the owner invites staff by phone with role *Kitchen staff* (orders, prep board, menu view) or *Manager* (everything except bank details and payouts). Maximum 5 staff. |
| Driver | Phone OTP | One device session at a time. A new login ends the previous session. |
| Admin | Email + password **plus mandatory TOTP 2FA** | Session timeout after 30 minutes idle. IP and device are logged on every login. |

- Sessions use HTTP-only secure cookies (SameSite=Lax) for the web. Inside the Flutter wrapper the same cookie session is used, so the wrapper needs no separate token handling except for background GPS (§5.4).
- OTP: 6 digits, 5-minute validity, maximum 5 attempts, then a 15-minute lock. Rate-limit per phone and per IP.
- **Pause registrations:** admin can pause new registrations for customers (per city), vendors (per city and vendor type) and drivers (per city and vehicle type). Existing users are unaffected. The registration page shows "Applications are currently paused in [city]" with an option to leave an email for later.

### 3.3 Admin roles (role-based access, city-scoped)

| Role | Scope | Can do |
|---|---|---|
| Super Admin (SA) | All countries | Everything: countries and cities, settings, integrations and keys, admin users, audit log, GDPR final escalation, B2B approval, payout release, data export. |
| City Manager (CM) | Assigned cities (one or many) | Vendor and driver approval, suspension, documents, zones, slots and shifts, holidays, city feature toggles, live operations, rating and attendance alerts, city analytics. |
| Accountant (ACC) | Assigned countries | Payments, refunds above the CS limit, invoices and credit notes, vendor and driver payouts, cash reconciliation, settlement statements, VAT reports, B2B billing. Commission and VAT settings are view-only. |
| Customer Service (CS) | Assigned cities | Support inbox, customer profiles, manual order entry, order fixes, refunds up to their limit, failed-delivery resolution, COD and subscription blocks, GDPR execution. |
| Marketing Manager (MKT) | Assigned countries | Coupons (within ceiling), banners, push and email campaigns, segments, loyalty, referral, gift and trial configuration, flash-deal approval, featured listing prices. |
| Web Manager (WEB) | Platform | FAQ and help content, email/SMS/push templates (non-financial fields), translations, legal documents. No access to personal, financial or operational data. |

Every admin action is written to the **audit log** (§16.15): actor, role, action, target, before/after values, IP and timestamp. The log is append-only and kept for at least 7 years.

---

## 4. Architecture and cross-cutting requirements

### 4.1 Recommended stack (the builder may substitute equivalents)

| Layer | Choice | Notes |
|---|---|---|
| Frontend | React + TypeScript (Next.js App Router or Vite SPA), Tailwind CSS, TanStack Query, i18next, Socket.io client, Leaflet/MapLibre or Google Maps JS | One codebase. Route groups per panel. Installable PWA manifests for `/app`, `/vendor` and `/driver`. |
| Backend | Node.js + TypeScript (NestJS or Express, modular), REST JSON API under `/api/v1`, OpenAPI spec | Modules: auth, geo, catalog, subscriptions, orders, dispatch, payments, wallet, invoicing, payouts, notifications, support, cms, settings, analytics, audit. |
| Database | MongoDB (replica set, transactions for money operations), geospatial indexes (`2dsphere`) for zones | Money is stored as integer minor units (grosze/cents) plus currency code. Never use floats for money. |
| Cache / locks / PINs | Redis | OTPs, PINs with TTL, rate limits, distributed locks for jobs, Socket.io adapter. |
| Jobs | BullMQ (Redis), with a cron scheduler for repeatable jobs | All jobs are idempotent and safe to re-run (§22). |
| Realtime | Socket.io over WSS | Rooms: `order:{id}`, `vendor:{id}`, `driver:{id}`, `admin:city:{id}`, `config`. |
| Files | S3-compatible private object storage | Signed URLs valid for 1 hour. No public document URLs. Images resized to WebP. |
| Maps | Google Maps Platform: Geocoding, Places Autocomplete, Routes / Distance Matrix, Route Optimization (or OR-Tools self-hosted for the routing solver) | API key editable by SA. Map tiles fall back to OpenStreetMap if the key fails. |
| Messaging | Email: SMTP / SendGrid / Postmark. SMS: Twilio or equivalent. Push: Firebase Cloud Messaging (web push via service worker; native push via the Flutter bridge). Masked calling: telephony provider (for example Twilio or Vonage). | Credentials editable by SA in Integrations. |
| PDF | Server-side HTML→PDF (Puppeteer/Playwright) | Invoices, receipts, credit notes, statements, kitchen sheets, shopping lists. |
| Observability | Structured logs, error tracking (Sentry), uptime checks, job dashboard | |

### 4.2 Configuration hierarchy and multi-country

`Platform → Country → City → Zone`. Every setting in §21 declares its lowest allowed scope. Lookup resolves from the most specific scope upwards (zone → city → country → platform default).

**Country configuration** (Admin → Locations → Country):
- ISO code, name, currency (PLN or EUR), default language and enabled languages
- Time zone default (each city can override)
- VAT rate table (§8.8)
- Tax-ID label and validator (PL: NIP; DE: USt-IdNr; FR: TVA intracom + SIRET) and VIES validation on/off
- Platform seller entity for this country: legal name, address, tax ID, registration number, bank account, invoice series prefix
- Payment providers and methods (§8.2)
- E-invoicing channel for B2B invoices: PL → KSeF; DE → XRechnung/ZUGFeRD; FR → Factur-X / PDP when mandated; otherwise PDF
- Allowed vendor legal statuses (§13.2.2) and the small-seller threshold
- Public-holiday import source
- Legal documents per language
- Phone number format

A **city** cannot be activated until its launch checklist passes:
- At least 1 zone
- At least 1 active slot with a linked shift
- Delivery fee configured
- Payment provider credentials valid
- Legal documents published in the city's default language
- Notification templates translated into the default language
- At least 1 approved vendor and 1 approved driver (warning only)

### 4.3 Time and dates

- All timestamps are stored in UTC. All business logic (cutoffs, slots, shifts, billing dates, "today") is evaluated in the **city's time zone**.
- Weeks start on Monday. Weekday numbers are ISO: 1 = Monday … 7 = Sunday.

### 4.4 Internationalisation

- UI languages at launch: English (fallback), Polish, German, French. Every user (customer, vendor, driver, office, admin) has a `language` preference, defaulting to the city's language.
- **One translation catalogue** holds UI strings, push, SMS and email templates, and PDF labels. Missing keys fall back to English. A **launch check** blocks city activation if any notification key is missing in the city's default language.
- Admin → Content → Translations: search keys, edit per language, import/export JSON, view missing-key report.
- Formatting of money, dates and numbers follows the user's locale. Prices display in the delivery country's currency.
- User-generated content (meal names, descriptions) is entered by the vendor in their language. Optional extra-language fields can be added per meal. Machine translation is out of scope.

### 4.5 Realtime and live configuration

- When an admin changes a setting, the server bumps a `configVersion` and emits `config:updated` on the `config` room. Open clients refetch `/api/v1/config/bootstrap`, which returns resolved settings for the user's scope, feature flags and visibility rules. **Changes apply in seconds, with no deploy or app update.**
- Settings changes keep history, and an SA can roll any setting back to a previous value for 30 days. Rollback is logged.

### 4.6 Security and privacy (GDPR Art. 32)

- TLS 1.2+ everywhere (TLS 1.3 preferred), HSTS, WSS for sockets, HTTP→HTTPS redirect.
- Encryption at rest for the database and object storage (AES-256, cloud-managed keys).
- **Field-level encryption** (application-level AES-256-GCM with a key in a KMS / secret manager) for: phone, email, street address lines, tax IDs of individuals, IBANs, ID-document numbers. Phone and email also store a keyed hash for lookups.
- Payment cards are never stored. Only provider tokens and last 4 digits / brand are kept (PCI scope stays with the provider).
- Integration secrets are stored encrypted. In the admin UI they show only the last 4 characters.
- Rate limiting on auth, OTP, PIN verification, coupon validation and search. CSRF protection for cookie sessions. Strict CSP. Input validation with schemas on every endpoint.
- Role- and scope-based authorisation on every endpoint (city scope for admins; vendor/driver can only access their own records).
- **Pre-launch deliverable:** a Security Architecture document describing encryption, key management, access control, backups (daily, 30-day retention, tested restore) and incident response.

### 4.7 Accessibility and UX quality

- WCAG 2.1 AA (European Accessibility Act applies to consumer e-commerce): keyboard navigation, visible focus, contrast ≥4.5:1, labelled controls, screen-reader-friendly status updates, no information carried by colour alone (badges always have icon + text).
- Touch targets ≥44 px on mobile panels. The driver panel uses large controls usable with gloves.
- Every list has loading, empty and error states. Every destructive action has a confirmation. Every form keeps input on error.

### 4.8 Design system

| Token | Value |
|---|---|
| Primary (Deep Green) | `#1F7A63` |
| Background (Soft Beige) | `#F5F5F0` |
| Text (Dark Gray) | `#2B2B2B` |
| Driver panel dark background | `#1A1A18`, text `#FFFFFF`, accent `#1F7A63` |
| Status colours | Success green, Warning amber `#E8A33D`, Danger red `#C8402F`, Info blue |
| Hot badge | `#DC5028` + 🔥 + text "Hot · Ready to eat" |
| Cold badge | `#3778C8` + ❄ + text "Cold · Reheat before eating" |

- Mobile panels: bottom tab bar. Desktop (≥1024 px): left sidebar with the same sections. Tablets: collapsible sidebar.
- Respect safe-area insets (`env(safe-area-inset-*)`) for the Flutter wrapper and installed PWAs.
- Dark mode: the driver panel is always dark. Other panels follow the system preference (optional; light mode is the default design).

---

## 5. Flutter wrapper bridge (Customer, Vendor, Driver)

### 5.1 What

The three mobile panels will later ship as Flutter apps that load the web panel in a WebView (`flutter_inappwebview` recommended). The web app must work identically in a normal browser, as an installed PWA, and inside the wrapper. Native capabilities (push, background location, camera, payments in a secure browser, deep links, maps navigation) are reached through one small, versioned JS bridge. **The web team builds the JS side and a mock native implementation for testing. The Flutter team implements the native side against this contract.**

### 5.2 Detection and handshake

- The wrapper appends `DMBWrapper/{app}/{version} ({platform})` to the WebView user-agent, where `{app}` is `customer`, `vendor` or `driver` and `{platform}` is `android` or `ios`.
- The wrapper injects `window.DMBNative` before page scripts run. The web app creates a single `nativeBridge` service:
  - `isWrapped()` → boolean
  - `call(method, params)` → `Promise<result>`
  - `on(event, handler)`
- **Transport:** JS calls `window.flutter_inappwebview.callHandler('dmb', {id, method, params})`. Native resolves with `{id, ok, result | error:{code,message}}`. Native pushes events by calling `window.DMBNative.emit(event, payload)`.
- **Handshake:** on load, the web app calls `app.getInfo`. If the returned `bridgeVersion` is lower than the server setting `wrapper.min_version.{app}`, the web app shows a blocking "Please update the app" screen with a store link.
- Every method has a **web fallback** (column below). The web app must never crash when the bridge is missing.

### 5.3 Bridge methods

| Method | Params | Result | Used by | Web fallback |
|---|---|---|---|---|
| `app.getInfo` | — | `{app, appVersion, build, bridgeVersion, platform, osVersion, deviceId, locale}` | all | Derived from the browser |
| `app.setStatusBar` | `{style:'light'\|'dark', color}` | ok | all | Theme-color meta tag |
| `app.exit` | — | ok | all (Android back at root) | No-op |
| `app.keepAwake` | `{enabled}` | ok | driver (during shift), vendor (prep board) | Screen Wake Lock API |
| `app.openStore` | — | ok | update screen | Store URL |
| `push.requestPermission` | — | `{status:'granted'\|'denied'\|'provisional'}` | all | Notification API |
| `push.getToken` | — | `{token, provider:'fcm'}` | all | Web push subscription via FCM service worker |
| `location.getCurrent` | `{highAccuracy}` | `{lat,lng,accuracy,timestamp}` | customer onboarding, driver | Geolocation API |
| `location.permissionStatus` | — | `{foreground, background}` | driver | Permissions API |
| `location.startTracking` | `{uploadUrl, authToken, intervalSec, distanceFilterM, shiftId}` | ok | driver | `watchPosition` + socket emit (foreground only) |
| `location.stopTracking` | — | ok | driver | `clearWatch` |
| `camera.capturePhoto` | `{maxWidth:1600, quality:0.8, uploadUrl?}` | `{dataUrl}` or `{uploaded:true, key}` | driver proof, vendor docs, kitchen photos | `<input type="file" accept="image/*" capture="environment">` |
| `file.pick` | `{accept:['image/*','application/pdf'], multiple}` | `[{name, mime, dataUrl}]` | document uploads | File input |
| `share.open` | `{title, text, url}` | ok | referral, gift | Web Share API → copy link |
| `browser.openSecure` | `{url, returnUrlPrefix}` | `{returnedUrl}` when the user comes back | payments (P24, Stripe 3DS, wallets) | Same-tab redirect, return via `returnUrl` |
| `maps.navigate` | `{lat, lng, label, mode:'driving'\|'bicycling'}` | ok | driver | Opens Google Maps URL |
| `phone.call` | `{number}` | ok | masked calls | `tel:` link |
| `haptics.impact` | `{style:'light'\|'medium'\|'heavy'\|'success'\|'error'}` | ok | PIN entry, driver alerts | Vibration API |
| `auth.getUploadToken` | — | `{token, expiresAt}` | background GPS | n/a |

**Events (native → web):**

| Event | Payload |
|---|---|
| `push.tokenRefreshed` | `{token}` |
| `push.received` | `{data}` (foreground) |
| `push.opened` | `{data}` (user tapped a notification; contains `deeplink`) |
| `deeplink.opened` | `{url}` |
| `app.back` | Android hardware back — web router handles it. If the web app is at its root route, it calls `app.exit`. |
| `app.resumed` / `app.paused` | — |
| `network.changed` | `{online}` |
| `location.trackingError` | `{code}` |

### 5.4 Rules

- **Push tokens:** after login, the web app registers the device: `POST /api/v1/devices {token, provider, app, platform, appVersion}`. It removes the device on logout. One user can have several devices. The server sends to all active devices for that role's app.
- **Notification payloads** always contain `deeplink` (for example `/app/orders/123/track`). Tapping a notification opens that route in the WebView.
- **Background GPS (driver):** the WebView is suspended in the background, so the native side posts locations **directly** to `POST /api/v1/driver/locations` with the short-lived upload token (refreshed through `auth.getUploadToken`).
  - Android: foreground service with a persistent notification "On shift — sharing location".
  - iOS: "Always" location permission with a background mode.
  - Tracking starts on Go Online and stops on Go Offline / shift end.
- **Payments inside the wrapper** always use `browser.openSecure` (SFSafariViewController / Chrome Custom Tabs) so 3-D Secure, BLIK, Apple Pay and Google Pay work. The provider return URL is a universal link / app link (`https://{domain}/pay/return?...`) that the wrapper intercepts and passes back to the WebView.
- **Universal links / app links:** the wrapper claims `/app/*`, `/vendor/*`, `/driver/*`, `/pay/return*` and `/gift/*` for its own app.
- **Files:** PDFs (invoices, statements) open in the system viewer through `browser.openSecure` with a signed URL.
- **Cookie consent** is shown inside the wrapper too (the web stack is the same). On iOS, analytics also respects the App Tracking Transparency result passed in `app.getInfo.att`.

### 5.5 Done when

- A mock bridge (dev-only query param `?mockNative=1`) simulates every method and event. Every flow passes in three modes: plain browser, PWA and mock-wrapped.
- When `wrapper.min_version.driver` is raised, outdated apps show the update screen.

---

## 6. Core domain model

Field lists are indicative (the builder adds timestamps, indexes and audit fields). Money fields are `{amountMinor:int, currency}`.

### 6.1 Main collections

| Collection | Key fields |
|---|---|
| `countries` | `code, currency, languages[], defaultLanguage, timezone, vatRates{}, sellerEntity{}, taxIdRules{}, paymentConfig{}, eInvoice{}, vendorLegalStatuses[], smallSeller{enabled, monthlyLimit, warningPct}, holidaySource` |
| `cities` | `countryCode, name, slug, timezone, status(draft/active/paused), defaultLanguage, centre{lat,lng}` |
| `zones` | `cityId, name, polygon(GeoJSON), status, deliveryFeeOverride?` |
| `slots` | `cityId, name{i18n}, windowStart, windowEnd, latestCutoff{type:'same_day'\|'prev_day', time}, availableWeekdays[], shiftId, status(draft/active/deactivating/disabled), deactivation{graceEndsAt, fallbackSlotId}` |
| `shifts` | `cityId, name, start, end, weekdays[], linkedSlotId` (1:1 with slot) |
| `holidays` | `countryCode\|cityId, date, name{i18n}, source(import/manual), status(pending/confirmed)` |
| `users` | `identity{phoneEnc, phoneHash, emailEnc, emailHash, verified{}}, roles[], language, notificationPrefs{}, marketingConsent{value, at}, legalAcceptances[]` |
| `customers` | `userId, alias, goal, diet, allergens[], budget{min,max}, ecoPreference, proofPreference(pin/photo), invoicePreference{type:'receipt'\|'company', company{name, taxId, address, billingEmail, vatValidatedAt}}, addresses[{id, label, line1Enc, lat, lng, zoneId, notes, isPrimary}], walletBalance, loyaltyPoints, flags{codBlocked, subscriptionBlocked, notes[]}, codStrikes[], referralCode, segmentIds[], companyId?` |
| `vendors` | `ownerUserId, staff[], type, cityId, zones[], status, legalStatus, kitchenPartnerId?, taxId, bankIbanEnc, commissionRateOverride?, cutoffs{perSlotType}, deliveryWeekdays[], capacityPerDay, vacation{from,to}, closures[], badges[], documents[], ratings{meal, count}, responseRate, smallSellerMonthly{}` |
| `kitchenPartners` | `name, countryCode, taxId, regNo, ibanEnc, contactEmail, status, contractDocKey` |
| `plans` | `vendorId, name{i18n}, description, dietTags[], allergens[], calorieTarget, temperatureType(hot/cold), reheatInstructions, pricePerDelivery, slotIds[], photos[], status(draft/active/archived), badgeTags[]` |
| `dishes` | `vendorId, name, description, photos[], nutrition{kcal, protein, carbs, fat}, allergens[], dietTags[], temperatureType, reheatInstructions, recipe[{ingredient, qty, unit}]` |
| `menuDays` | `planId, date, mainDishId, swapDishIds[], status(confirmed/pending)` |
| `extras` | `vendorId, name{i18n}, description, photo, price, vatCategory, allergens[], maxQtyPerDelivery, availableSlotIds[], availableWeekdays[], dailyCap?, status` |
| `subscriptions` | `customerId, payer{type:'customer'\|'company', companyId?}, type(single/rotation/family), schedule[{weekday, slotId, vendorId, planId}], members[{label, planId}] (family), dayAddresses{weekday: addressId}, recurringExtras[{extraId, qty, weekdays[]}], billingCycle(weekly/fortnightly/monthly/annual), paymentMode(prepaid/cod/company), paymentMethodRef, currentPeriod{start, end, invoiceId}, status, cancelAtPeriodEnd, trial{applied, discountPct}, pendingCycleChange?, specialInstructions` |
| `deliveries` | `subscriptionId?, selectOrderId?, customerId, vendorId, date, slotId, addressSnapshot, zoneId, cutoffAt, status, boxes[{type:'meal'\|'family_set'\|'extra', dishId\|extraId, label, qty, price}], pricing{food, extras, deliveryFee, discount, tip, total, vat[]}, paymentMode, codAmountDue, codCollected?, proofMethod, deliveryPinRef, batchId, driverId, statusHistory[], specialInstructions{text, allergenFlag, acknowledgedAt, acknowledgedBy}, failure{reason, photoKey, disposition, note}, rating{meal, delivery, overall, comment, editedOnce}, credits[]` |
| `selectOrders` | `customerId, date, slotId, vendorId, items[], dealId?, status, acceptDeadline, payment` |
| `batches` | `vendorId, driverId, slotId, date, pickupWindow, deliveryIds[], status(planned/ready/collected), pinRef, pinAttempts` |
| `routes` | `driverId, shiftId, date, stops[{type:'pickup'\|'drop', refId, eta, seq, status}], hasColdMeals, hasCodStops, plannedAt` |
| `drivers` | `userId, cityId, zones[], vehicleType, status, documents[], bankIbanEnc, isOnline, lastLocation, cashBalance, cashLimit, ratings{delivery, count}, attendance{}, legalStatus` |
| `driverShifts` | `driverId, shiftId, date, status(scheduled/confirmed/active/completed/no_show/cancelled), confirmedAt, checkedInAt, checkedOutAt, guarantee{applied, amount}` |
| `payments` | `ownerType, ownerId, purpose(subscription_period/select/extra/topup/tip/gift/b2b_invoice/featured), provider, method, amount, status, providerRef, attempts[]` |
| `walletTransactions` | `customerId, type(credit/debit), reason(skip/refund/referral/topup/order/expiry/adjustment), amount, refType, refId, balanceAfter` |
| `invoices` | `countryCode, series, number, type(receipt/invoice/credit_note/consolidated/self_billing_statement), buyer{}, seller{}, lines[{desc, qty, net, vatRate, vat, gross}], totals, relatedInvoiceId?, pdfKey, eInvoice{channel, status, externalId}, retentionUntil` |
| `payouts` | `partyType(vendor/driver/kitchen_partner), partyId, period, gross, deductions[], cashNetted, net, status(draft/approved/paid/failed), statementInvoiceId` |
| `cashLedger` | `driverId, type(collected/deposited/netted/adjustment), amount, deliveryId?, recordedBy` |
| `companies` | `name, countryCode, taxId, address, billingEmail, managers[], status, discountTier, creditLimit, paymentTermsDays, policy{employeeCanSkip, employeeCanSwap}, overdue` |
| `promotions` | `type(coupon/trial/flash_deal/surprise_box/referral/retention), rules{}, budget, usage` |
| `badgeTypes` / `vendorBadges` | Badge definitions (eco packaging, dietitian-certified + specialism, …), applications, documents, verification, expiry |
| `reviews` | `deliveryId, vendorId, driverId, ratings{}, comment, vendorResponse{text, at, editableUntil, hiddenByAdmin}` |
| `tickets` | `type(complaint/refund/failed_delivery/payment_failure/gdpr_deletion/driver_issue/vendor_issue/general), requester, relatedRefs, status, slaDueAt, assignee, messages[], actions[]` |
| `notifications` | `userId, app, type, channel, payload, status, sentAt, readAt` |
| `settings` / `settingsHistory` | `key, scopeType, scopeId, value, updatedBy` |
| `legalDocuments` / `legalAcceptances` | Versioned documents per type and language; acceptance per user and version |
| `auditLog` | Append-only |

### 6.2 State machines

**Subscription**

```
draft ──checkout──▶ pending_payment ──paid──▶ active
                └──COD / company confirmed──▶ active
active ──pause──▶ paused ──resume / auto──▶ active
active ──cancel──▶ cancelling (cancelAtPeriodEnd) ──period end──▶ ended
cancelling ──"Keep my subscription"──▶ active
active ──renewal failed ×3──▶ payment_hold ──payment fixed──▶ active
active ──admin/vendor ended──▶ ended (with credit)
```

`payment_hold` = no new deliveries are materialised. Already-locked deliveries still go out.

**Delivery**

```
scheduled (editable) ──cutoff──▶ locked ──vendor starts──▶ preparing ──ready──▶ ready_for_pickup
──PIN verified──▶ collected ──driver departs to stop──▶ out_for_delivery ──proof──▶ delivered
                                                                       └──fail──▶ failed
scheduled ──skip──▶ skipped        scheduled ──holiday / vacation──▶ cancelled_by_platform
```

Select orders add `awaiting_vendor_acceptance` before `locked`, and `rejected` / `expired` (auto-refund) as alternative endings.

**Vendor / driver account**

```
draft ──submit──▶ pending_review ──approve──▶ active
pending_review ──reject(reason)──▶ rejected ──resubmit──▶ pending_review
active ──suspend(partial|full, reason)──▶ suspended ──reinstate──▶ active
active ──document expired──▶ suspended (auto) ──renewed + approved──▶ active
```

Drivers additionally have a temporary **force-offline** state that does not suspend the account.

**Payment**

`created → pending → succeeded | failed | cancelled`, then `refunded | partially_refunded`.

---

## 7. Locations and logistics configuration

### 7.1 Zones

**What:** Polygons drawn on a map in Admin → Locations → Zones. They decide where the platform delivers and which vendors a customer sees.

**Rules:**
- Zones in a city must not overlap. The editor rejects overlapping polygons.
- An address belongs to the zone whose polygon contains its coordinates (`$geoIntersects`).
- **Address validation is mandatory everywhere** an address is entered (onboarding, profile, checkout, Select, office addresses). Outside every zone → error "We don't deliver to this address yet". The attempt is logged with coordinates and city for the expansion-demand map (§16.14).
- Vendors pick the zones they serve from the zones in their city. Customers only ever see plans and vendors that serve the zone of the delivery address used for that day.

### 7.2 Slots and shifts (dynamic)

**What:** Admin owns the list of delivery slots per city (for example Breakfast 7–9, Lunch 12–14, Dinner 18–20, Late Dinner 20–21:30). Every slot is served by exactly one driver shift.

**Rules:**
- Creating a slot requires: name (per language), delivery window, available weekdays, latest cutoff, and the linked shift. The shift is created automatically with defaults: start = window start − pickup lead (default 45 min), end = window end + 15 min. Admin can adjust it.
- A new slot starts as **draft**. Activation requires the linked shift to exist and be active. A shift cannot be deactivated while its slot is active (referential integrity).
- **Latest cutoff** is the hard limit for route planning. Vendor cutoffs (§13.7) can be earlier, never later.
- **Weekend weekdays** (Sat/Sun) can be added to a slot only when `weekend_delivery.enabled` is on for the city. Vendors can offer weekend delivery only on slots that have weekend days.
- **Deactivating a slot:**
  1. Admin sees "N active subscriptions use this slot" and picks a fallback slot.
  2. The status becomes `deactivating` with a grace period (default 14 days).
  3. Affected customers get push + email + an in-app blocking prompt "Your [slot] slot is ending on [date] — choose a new slot".
  4. When the grace period ends, remaining subscriptions move to the fallback slot automatically and the customer is notified.
  5. The slot disappears from new checkouts immediately.
- Slot changes are visible in the customer app within seconds (§4.5).

### 7.3 Business holidays and closures

**What:** No-delivery dates per country or city.

**Rules:**
- In January (or on demand), the system imports the country's public holidays for the next year as **pending**. Admin must confirm each one. There is never an automatic application.
- Admin can add custom closure dates per city.
- For a confirmed holiday, all deliveries that date become `cancelled_by_platform`:
  - Prepaid subscriptions: the end date is extended by the same number of deliveries.
  - COD: nothing to compensate.
  - Company plans: not billed.
- Customers are notified 7 days and 3 days before (push + email). The calendar shows a distinct holiday icon and the holiday name. Vendors are notified 7 days before. Driver shifts that day show "Platform holiday — no shift".
- Vendor-specific closures and vacations are covered in §13.7.

### 7.4 Delivery fee

**What:** One formula decides the delivery fee shown to customers.

**Rules:**
- `fee = base + perKm × distance(vendor → address)`, where `base` is the zone override if set, otherwise the city default.
- Subscription deliveries get `subscription_discount_pct` off the fee. Select orders pay the full fee.
- If the delivery's food + extras value ≥ `free_over_value`, the fee is 0.
- Family Box: one fee per stop, not per member.
- Distance is the road distance from the routing provider, cached per vendor-address pair. If the routing provider is unavailable, straight-line distance × 1.3 is used.
- Fee changes apply only to periods and orders created after the change. Existing paid periods keep their price.

### 7.5 Routing and dispatch settings

Per city:
- Optimisation priority: `balanced` (default), `fastest` or `most_deliveries`
- Planning lead time (minutes after the slot's latest cutoff at which routes are generated; default 15)
- Vehicle capacity in boxes per vehicle type (bicycle 15, e-bike 20, scooter 30, car 60)
- Maximum route duration

Algorithm details are in §14.3.

---

## 8. Money engine: pricing, payments, COD, wallet, tax, invoices

### 8.1 Price composition (one function used everywhere)

**What:** A single server function `quote()` prices everything: subscription periods, single deliveries, Select orders, extras and changes. Checkout, the calendar, change previews, invoices and admin views all call it. No price is ever computed in the UI.

**Rules:** For each delivery:

```
food      = Σ plan.pricePerDelivery for each meal box (family: each member's plan)
extras    = Σ extra.price × qty
fee       = delivery fee (§7.4), after the subscription discount / free threshold
discount  = promotions per stacking rules (§8.10) + B2B tier discount (company payer)
tip       = optional, added after delivery (§8.12)
total     = food + extras + fee − discount
```

- A **subscription period** price is the sum over every delivery in that period (actual dates from the schedule, minus holidays and already-known vendor closures), then minus the cycle discount (annual) and the trial discount (first period only).
- All prices are **VAT-inclusive (gross)**. The VAT split is computed per line (§8.8).
- `quote()` returns a full breakdown (per delivery and per line) plus a `quoteId` valid for 15 minutes. Checkout submits `quoteId` + `expectedTotal`. If the server's recomputed total differs, the API returns `PRICE_CHANGED` with the new quote and the UI shows "Price updated" before the customer can confirm.
- **Price changes by vendors** apply only to periods that start ≥ `price_change.notice_days` (default 7) after the change. Affected subscribers get push + email: "Maria's Kitchen updated the price of Keto Lunch from X to Y from [date]".

### 8.2 Payment providers and methods

| Country | Online provider | Methods | Can auto-renew? |
|---|---|---|---|
| Poland | Przelewy24 | Card (tokenised), BLIK, bank transfer (pay-by-link) | Card: yes. BLIK / transfer: no — renewal uses a pay link (§8.4). |
| Germany | Stripe | Card, Apple Pay, Google Pay, SEPA Direct Debit | Card / wallets / SEPA: yes (saved PaymentMethod, off-session). |
| France | Stripe | Card, Apple Pay, Google Pay, SEPA Direct Debit | Yes. |
| All | Internal | Wallet balance; COD (where enabled, §8.6); company invoice (B2B, §15) | Wallet: yes, if the balance covers the amount. |

**Rules:**
- The provider is chosen by the **delivery country**, not by the customer. Each country lists enabled methods. Admin can switch individual methods off (for example BLIK).
- Checkout shows only methods that are enabled, applicable to the purchase type and allowed for this customer (for example, COD is hidden when the customer is COD-blocked).
- Saved payment methods (CA Profile → Payment methods): list, add, remove, set default. Removing the method used by an active prepaid subscription requires choosing a replacement.
- Webhooks from P24 and Stripe are the source of truth for payment status. They are verified by signature and processed idempotently by provider event ID. The return page polls the payment status. A reconciliation job re-checks payments still pending after 15 minutes.
- Credentials per country are stored in Integrations. When an SA rotates a key, in-flight payments complete on the old key: keep the old key active for 30 minutes.

### 8.3 Checkout payment flows

| Purchase | Allowed payment modes |
|---|---|
| New subscription (weekly / fortnightly / monthly) | Prepaid online (period charged upfront), wallet (full or partial + online for the rest), **COD (pay per delivery)** if allowed |
| Annual subscription | Prepaid online only (upfront discount requires prepayment) |
| Gift subscription | Prepaid online only |
| Select order | Online, wallet, COD if allowed |
| One-off extra on an existing delivery | Follows that delivery's payment mode: prepaid → charge the saved method / wallet immediately; COD → added to the delivery's cash amount; company → paid by the employee personally (online/wallet) |
| Wallet top-up | Online only |
| Tip | Online or wallet only (never cash through the system; customers may of course tip drivers in cash outside the system) |
| Featured listing (vendor) | Vendor wallet balance (deducted from earnings) or online card |

- Terms of Sale acceptance checkbox (unticked by default) is mandatory on a customer's first subscription and whenever a new Terms of Sale version requires re-acceptance. The acceptance version and timestamp are logged.
- Order of operations: create the subscription in `pending_payment` → create the payment → redirect / secure browser → webhook → `active` → materialise deliveries → notify customer and vendor. Abandoned `pending_payment` subscriptions are deleted after 1 hour.

### 8.4 Renewals (prepaid subscriptions)

**Rules:**
- The renewal charge for the next period is attempted **48 hours before the next period starts**.
- If the customer's method can auto-charge (card, wallet, SEPA, wallets): charge off-session. Use the wallet first if `wallet.use_for_renewals` is on and the balance covers the full amount.
- If it can't (BLIK, bank transfer): 3 days before the period end, send push + email + an in-app card "Pay for your next week" with a pay link. Treat it as unpaid if it's still unpaid when the period starts.
- **Annual plans** auto-renew. A reminder goes out 30 days before expiry, with one-tap cancel.
- **Gift subscriptions** never auto-renew. Seven days before the end, the recipient is offered "Continue with your own subscription".

### 8.5 Payment failure flow (prepaid renewals)

| Step | Timing | What happens |
|---|---|---|
| Attempt 1 | Renewal time | Silent. |
| Retry 1 | +24 h | Silent retry. |
| Retry 2 | +48 h | Retry. If it fails: push + email "Your payment failed — update your payment method to keep your meals", deep link to Payment methods. Admin alert (CS + ACC): "Payment failure — Anna K. — attempt 2/3 — 89 PLN". |
| Retry 3 | +72 h | Retry. If it fails: subscription → `payment_hold`. Push + email "Subscription paused — payment failed". CS ticket created (type `payment_failure`). |

- **Grace window:** deliveries continue during the 72 h retry window. The value of deliveries made while unpaid becomes a customer debt if the period is never paid. The debt shows in the customer profile, blocks new purchases until paid, and feeds the bad-debt report (§16.14).
- **Customer fixes it:** updating the payment method (or paying the pay link) triggers an immediate charge. On success the status becomes `active`, materialisation resumes, and the customer is told "Subscription resumed".
- Vendors and drivers are unaffected during the retry window. Deliveries not yet locked are simply not materialised while on hold.
- Accountant dashboard card: payment failures today / resolved / pending.

### 8.6 Cash on delivery (COD)

**What:** The customer pays in cash at the door. One setting family controls it for **all** panels.

**Settings:** `cod.enabled` (city master switch), `cod.allowed_for.{select|extras|subscriptions}`, `cod.max_amount_per_delivery`, `cod.strikes_to_block`, `cod.strike_window_days`, `cod.no_show_fee.enabled`, `driver.cash_limit`.

**Rules: eligibility (checked server-side at checkout and when adding extras)**
- `cod.enabled` is on for the delivery city, and the purchase type is in `cod.allowed_for`.
- The customer's phone is verified, the customer is not `codBlocked`, and they have no unpaid debt.
- The delivery total ≤ `cod.max_amount_per_delivery`.
- Not available for annual plans, gift subscriptions, company-paid plans or wallet top-ups.

**Rules: COD subscription ("Pay per delivery")**
- No upfront charge. The subscription becomes `active` immediately after checkout (phone verification required).
- Each delivery carries `codAmountDue` = that delivery's total (meal(s) + extras + fee − discounts), fixed at cutoff.
- The calendar and Home show "Pay at door: 32.00 PLN" on each COD delivery. A notification at "out for delivery" reminds the customer of the amount.
- Skip, pause and holidays need no compensation: nothing was paid.
- Billing cycle on COD only defines when the schedule repeats and when trial pricing ends. There is no period invoice. A receipt is issued **per delivered delivery** with payment method "cash".
- Cancel takes effect after the last already-locked delivery (there is no paid period to run out).
- The customer can switch a COD subscription to prepaid at any time (Profile → Subscription → Payment). The switch takes effect from the next unlocked delivery and charges the remainder of the current period. Switching prepaid → COD takes effect at the next period start (if eligible).

**Rules: driver side**
- The delivery screen shows an amber card "Collect 32.00 PLN cash". The driver must tap **Cash collected** (with the amount pre-filled; partial amounts are not allowed) before **Confirm delivered** is enabled. Proof (PIN / photo) is still required.
- On confirmation: `codCollected = true`, `driver.cashBalance += amount`, and a `cashLedger` entry is created.
- If the customer cannot pay: the driver marks a failed delivery with reason "Customer refused / could not pay" (§14.7). The box is returned to the vendor or handled per the disposition rules.
- **Cash limit:** at 80% of `driver.cash_limit` the driver gets a warning push. At 100%, the router stops assigning COD stops to that driver (already-assigned stops stay), and the driver and city manager are alerted with "Deposit cash to continue receiving cash orders".

**Rules: cash settlement**
- Cash is settled by **netting against the driver's weekly payout**: payout = earnings − cash held.
- If cash held > earnings, the driver must deposit the difference at a city hub or by bank transfer. The Accountant records the deposit in Admin → Finance → Cash reconciliation, which creates a `cashLedger` entry and reduces the balance.
- The driver sees every collection, deposit and netting entry in Earnings → Cash.

**Rules: risk controls**
- A COD **strike** is recorded when a COD delivery fails for a customer-side reason (not home, refused / could not pay, wrong address given).
- `cod.strikes_to_block` (default 2) strikes within `cod.strike_window_days` (default 60) automatically sets `codBlocked`. COD subscriptions then move to `payment_hold` and the customer is asked to add an online payment method. CS can lift the block (logged).
- If `cod.no_show_fee.enabled`, the delivery value of a customer-fault COD failure becomes customer debt. If off (default), only the strike is recorded.
- **Vendors are always paid** for prepared, locked deliveries, including COD failures caused by the customer (the platform carries that loss).

**Settings coherence:** turning `cod.enabled` off for a city:
- immediately hides COD at checkout,
- moves active COD subscriptions to "payment method required" (push + email + in-app prompt; 7-day grace during which already-scheduled COD deliveries still run),
- keeps driver cash collection active until the last COD delivery is done, and
- keeps cash reconciliation available until all balances are zero.

### 8.7 Wallet

**What:** A customer credit balance in the country's currency.

**Credits come from:**
- Skip credits (if compensation mode = wallet)
- Refunds (when the customer or CS chooses wallet)
- Downgrade / change credits
- Referral rewards
- Retention offers
- Top-ups (if enabled)
- Gift subscription remainders
- Admin adjustments (CS/ACC, with reason)

**Debits:** checkout, renewals (if enabled), extras, tips.

**Rules:**
- The wallet is per country. A user with addresses in two countries has two balances.
- Top-up amounts: preset 50 / 100 / 200 + custom, minimum 20 (PLN; EUR equivalents per country).
- Credits from promotions (referral / retention) can be set to expire (default: never). Refund credits never expire.
- Wallet credit can be withdrawn to the original payment method only by CS refund action. Customers cannot cash out.
- If `wallet.enabled` is off for a country: the wallet UI is hidden, skip compensation switches to "extend end date", refunds go to the original method, and existing balances stay usable at checkout until spent.
- Every movement is a `walletTransaction`. The balance is derived and checked by a nightly reconciliation job.

### 8.8 Tax engine (VAT)

**What:** One engine computes VAT for every line on every document, from country rate tables. Admin can change rates. Changes apply to transactions created after the effective date.

**Commercial model (applies in all countries):** the platform sells meals and delivery to the customer in its own name, as a reseller / commissionaire, and issues every customer document. Vendors sell to the platform. The platform's margin on food is the vendor commission. This gives customers one seller, one receipt and one VAT treatment, regardless of the vendor's tax status. *(The country rate tables and this model must be confirmed by a local tax adviser before launch. The engine is fully configurable.)*

**Default rate table** (editable per country with effective dates):

| Line category | PL | DE | FR |
|---|---|---|---|
| Prepared meals | 8% | 7% (takeaway/delivery) | 10% |
| Basic food items (if a vendor category qualifies) | 5% | 7% | 5.5% |
| Delivery fee | 23% | 19% | 20% |
| Platform services to vendors (featured listings, instant payout fee) | 23% | 19% | 20% |
| Tips | Outside the platform's taxable turnover (passed 100% to the driver). Configurable per country. | same | same |

**Rules:**
- Prices are gross. `net = gross / (1 + rate)`, VAT = gross − net. Rounding happens per line to the minor unit. Document totals = Σ lines.
- Discounts reduce the gross of the lines they apply to (proportionally across lines when order-level). VAT is computed on the discounted price.
- Every extra and every dish carries a VAT category (default "prepared meals"). Vendors see the applicable rate when pricing ("This item: 8% VAT").
- **No reverse charge** for meals or delivery: they are supplied and consumed locally, so local VAT always applies. VIES / tax-ID validation is used only to confirm a business buyer's identity on invoices.

### 8.9 Customer documents and invoicing

| Document | When | Issuer → recipient | Contents |
|---|---|---|---|
| **Receipt** (simplified invoice) | Prepaid subscription: when the period is paid. Select: when paid. COD: per delivery, when delivered. Extras: with the delivery's document or on separate payment. | Platform (country entity) → customer | Seller details, document number, date, lines with gross price and VAT rate, VAT summary per rate, payment method, total. Optional line "Prepared by [vendor display name]" (visibility toggle). |
| **Company invoice** (full VAT invoice) | Instead of a receipt, when the customer's invoice preference = company *before payment* (PL rule: the buyer's tax ID must be known at sale time) | Platform → company of an individual customer | All legally required fields: both parties' tax IDs, sequential number, issue and sale dates, service period, lines with net / rate / VAT / gross, payment status. Sent to the e-invoicing channel where mandatory (PL: KSeF). |
| **Monthly consolidated invoice** | 1st of the month, 06:00 city time, for B2B office companies | Platform → company | All delivered company-paid deliveries of the previous month, grouped per employee, with the tier discount. Payment terms (default 14 days). Bank transfer details. E-invoicing channel per country. |
| **Credit note** | Any refund (full or partial) of an invoiced amount (company invoice or consolidated invoice) | Platform → same buyer | References the original number. Negative amounts, pro-rata per line for partial refunds. Separate number series. Receipts are corrected per country rules (corrected receipt / credit note). |
| **Vendor self-billing statement** | Weekly with each vendor payout | Platform on behalf of vendor (self-billing agreement accepted at onboarding) | Purchase of meals from the vendor: gross food sales, commission (platform margin), vendor VAT (if VAT-registered), net payable. For small sellers: monthly statement with "No VAT — seller not VAT-registered". |
| **Driver payout statement** | With each driver payout | Platform → driver | Deliveries, failed-delivery pay, guarantee top-up, bonuses, tips, cash netted, net paid. Self-billing invoice wording when the driver is a VAT-registered business. |

**Rules:**
- **Numbering:** sequential, gap-free per country × document type × series (for example `DMB-PL-2026-11-000123`, `CN-PL-2026-11-000004`). Allocated inside a DB transaction.
- **Retention:** 7 years minimum, even after GDPR deletion (personal fields on stored invoices are kept as legally required, never shown again in product UIs). Invoices cannot be deleted. Corrections happen only through credit notes.
- **Delivery to the customer:** documents are emailed to the customer (or the billing email for company invoices) and downloadable from Orders and Profile → Invoices.
- **Email templates:** admins can edit email templates around invoices, but never the legally required invoice fields.

### 8.10 Discounts and stacking rules

**Discount types:**
- Coupon (code)
- Trial (first period)
- Referral (referee's first order)
- Retention offer
- Flash deal / surprise box price (Select only; this is the item's price, not a discount)
- B2B tier discount
- Annual cycle discount
- Family discount (optional)

**Stacking:**
1. **At most one promotional discount per checkout**: coupon *or* trial *or* referral *or* retention. If several apply, the system applies the one with the largest saving and shows "Best offer applied". The customer can choose another one.
2. Structural discounts **stack** with the promotional one: annual cycle discount, family discount, B2B tier, subscription delivery-fee discount.
3. Promotions never apply to tips or wallet top-ups.
4. A promotion applies to a whole period (subscription) or a whole order (Select), not per delivery. The exception is the trial, which applies to the first period's deliveries.
5. The coupon ceiling `coupons.max_discount_pct` limits every coupon MKT creates.
6. Each promotion has a validity window, usage limit per customer and in total, country / city scope, eligible purchase types, minimum value and budget cap. When the budget is used up, the promotion stops automatically.
7. **Omnibus rule (EU):** wherever a reduced price is announced (flash deal, surprise box, plan promotion), show the lowest price of that item in the previous 30 days.

### 8.11 Refunds and credits

**Rules:**
- Refund destinations: original payment method or wallet. The customer chooses when CS offers it. COD-paid amounts can only be refunded to the wallet or by manual bank transfer, recorded by ACC.
- CS can refund up to `refunds.cs_limit` (default 150 PLN; per-agent override). Larger refunds go to ACC/SA approval in the same ticket.
- Every refund creates a payment refund (or wallet credit), a credit note when an invoice exists, an audit entry and a customer notification ("Refund of X — processing" → "completed"). The order shows refund status.
- Automatic credits (no CS action) happen for:
  - skipped prepaid deliveries (wallet mode),
  - Select orders rejected or not accepted by the vendor,
  - deliveries cancelled by the platform or vendor (vacation-overlap edge cases, vendor suspension, slot removal),
  - removed extras before cutoff.

### 8.12 Tips

**Rules:**
- After a delivery is delivered, the customer may add a tip within 24 h (on the rating screen or order detail). Options come from `tips.options` (default 5 / 10 / 15% of the delivery total, plus custom). Nothing is pre-selected unless the setting says so.
- Paid online or from the wallet.
- 100% goes to the driver and appears in the driver's earnings as "Tips (100% yours)". The platform takes nothing.
- If `tips.enabled` is off: no tip UI for customers, and no tips section for drivers.

---

## 9. Subscription engine

### 9.1 Subscription types

| Type | What | Rules |
|---|---|---|
| **Single maker** (default) | One vendor, one plan, delivered on chosen weekdays in a chosen slot | `schedule` entries all share the same vendor and plan. If per-day slots are enabled, each weekday can have its own slot. |
| **Smart Rotation** | 2 to `rotation.max_makers` (default 5) vendors from the customer's zone, each assigned to specific weekdays | Each weekday maps to exactly one vendor + plan. Each vendor gets ≥ `rotation.min_days_per_maker` days. The union of days = the delivery days. Only vendors serving the zone, of an allowed type (`rotation.allowed_vendor_types`) and active on those weekdays and slots are offered. Auto-assign button = round-robin. Each vendor's own cutoff applies to its days. **Swap on a rotation day picks another dish from that day's vendor** (it never switches vendor). Vendors see only their own deliveries and never know about the rotation. Hidden completely when `rotation.enabled` is off. |
| **Family Box** | 2–4 people in one household, one vendor, one shared schedule, one address, one stop | Each member has a label (name / initial) and picks a plan from the same vendor. Price = Σ member plan prices (− optional family discount) + one delivery fee per stop. The vendor prepares separately labelled sets. The driver sees "Family Box × 3 sets" at one stop with one PIN. Family Box cannot be combined with Smart Rotation. Hidden when `family_box.enabled` is off. |

### 9.2 Schedule

- **Days:** preset "Mon–Fri" or "Mon–Sun". If `schedule.custom_days.enabled`, the customer picks any weekdays. Sat/Sun are offered only if the slot has weekend days and the vendor delivers those days.
- **Slot:** one slot for all days by default. If `schedule.per_day_slots.enabled`, a different slot per weekday.
- **Max deliveries per customer per date** across all subscriptions = `schedule.max_slots_per_day` (default 2, for example Lunch + Dinner). A second slot is added through **Add a delivery slot** (§9.6). That creates a second subscription (with a different vendor) or extends the current schedule (same vendor and plan).
- **Address per weekday:** the customer can assign saved addresses to weekdays (Home Mon/Wed/Fri, Office Tue/Thu). Each address must be in a zone the chosen vendor serves. One-off address changes per delivery are possible from the calendar before cutoff.
- **Start date:** the customer picks any date from the earliest date whose cutoff is still open up to `subscription.start_date_max_days_ahead` (default 14) days. Periods are anchored to the start date.

### 9.3 Billing cycles

| Cycle | Period | Availability | Notes |
|---|---|---|---|
| Weekly | 7 days | Always on (core product) | |
| Fortnightly | 14 days | `billing_cycles.fortnightly` | Same delivery days every week, billed every 14 days. |
| Monthly | 1 calendar month from the start date | `billing_cycles.monthly` (default on) | |
| Annual | 12 months | `billing_cycles.annual` (default off) | Prepaid only. Discount `annual.discount_pct` (default 17%, "2 months free"). |

- **Trial:** if `trial.enabled` and the customer is new (no previous paid or delivered order, verified phone, no other account on the same payment-card fingerprint or address), the first period gets `trial.discount_pct` (default 50%) off food. Checkout must say clearly: "First week 50% off. From [date] you pay X per week. Cancel anytime."

### 9.4 Delivery materialisation

- A daily job creates `deliveries` for every active subscription for the next `menu.preview_days` (default 10) days. It is idempotent: there is one delivery per subscription × date × slot.
- Each delivery takes:
  - its dish from `menuDays` (or "Menu coming soon" if the vendor hasn't confirmed that date yet; the customer is notified when it's confirmed),
  - the address for that weekday,
  - recurring extras,
  - the cutoff time (§13.7).
- No delivery is created for: holidays, vendor closure or vacation dates, dates after `cancelAtPeriodEnd` end, `payment_hold` or `paused` periods, or blocked customers.
- At cutoff, a job locks the delivery: it freezes the content, address, price and `codAmountDue`. The vendor's order list then counts it.

### 9.5 Calendar actions (customer)

All actions are available only before the delivery's cutoff. After cutoff a lock icon shows "Locked — being prepared". Each action states its money effect before confirming.

| Action | Rules | Money effect |
|---|---|---|
| **Skip** | Up to `skip.max_per_month` per calendar month (0 hides the button; −1 = unlimited). Counter "1/2 skips used this month". | Prepaid: wallet credit of the delivery value (food + extras + fee − proportional discount), or the end date is extended by one delivery if `skip.compensation = extend_end_date` (forced when the wallet is disabled). COD: none. Company: not billed (if company policy allows employee skips). |
| **Unskip** | Before cutoff. | Reverses the credit / extension. |
| **Pause** | Choose a date range of up to `pause.max_days` (default 7) consecutive days. Auto-resume. | Prepaid: the end date is extended by the paused deliveries (no wallet credit). COD / company: none. |
| **Swap dish** | Choose from that date's `swapDishIds` of the same vendor and plan. Shown only if the vendor offers alternatives. | Swap dishes have the same price as the plan (no price difference). |
| **Change address (this delivery only)** | Pick a saved address. Must be in a zone the vendor serves. | Fee recalculated. Difference charged / credited (prepaid) or applied to the cash amount (COD). |
| **Add / remove extras** | See §10. | |
| **Special instructions** | Free text up to 200 characters, per delivery or as the subscription default ("no onions"). Allergen keywords are flagged to the vendor (§13.5). | — |

### 9.6 Changing a subscription

The engine supports one generic **Change** flow. It always shows a **preview** before confirming: what changes, effective date, and the money difference.

| Change | Effective from | Money |
|---|---|---|
| Change plan (same vendor), switch vendor, change days or slot, edit rotation, edit family members, change recurring extras | **First delivery not yet locked by cutoff** | Prepaid: value of the remaining unlocked deliveries under the old setup vs the new setup for the rest of the current period. Difference charged now or credited to the wallet. COD: new prices apply to future deliveries. Company: billed as delivered. |
| Change billing cycle (weekly ↔ fortnightly ↔ monthly) | Next period start | The next renewal uses the new cycle. |
| Upgrade to annual | Annual starts at the next period start, charged then | The current period runs to its end. |
| **Add a delivery slot** (for example add Dinner) | First unlocked date | Same vendor and plan: schedule extended, difference charged. Different vendor: a new subscription goes through checkout. Respects `schedule.max_slots_per_day`. |
| Address change to another zone | Immediately for unlocked deliveries | If the current vendor doesn't serve the new zone, the system says "Maria's Kitchen doesn't deliver to this address — choose a new vendor" and runs the switch-vendor flow before saving. |

- Preferences (allergens, address book, invoice preference, loyalty points) always carry over.
- Vendor switches and rotation edits are checked against vendor capacity and serving zones.

### 9.7 Cancel and resume

**Rules:**
- **Cancel** is reachable in ≤2 taps from Profile → Subscription and from Home → Manage. It is never hidden (EU consumer law).
  - Prepaid: `cancelAtPeriodEnd = true`, status `cancelling`. The confirmation screen says "Your subscription ends on [date]. You will receive N more deliveries." Deliveries continue to the end of the paid period. No pro-rata refund for weekly / fortnightly / monthly.
  - **Annual:** unused deliveries are refunded to the original method or wallet, valued at the non-discounted price minus the discount already received (never negative).
  - COD: ends after the last locked delivery.
  - An optional cancellation reason (single choice + text) feeds churn analytics.
- **Keep my subscription:** while `cancelling`, one tap reverses the cancellation.
- **Resubscribe** after the end: "Restart" button with the previous configuration pre-filled.
- A company plan can only be cancelled by the office manager.

### 9.8 Vendor-side events affecting subscriptions

| Event | Effect on subscribers |
|---|---|
| Vendor vacation (§13.7) | Deliveries in the range are not created. Prepaid end date extended. Subscribers notified when the vacation is set and on the return day. Rotation: only that vendor's weekdays are affected. |
| Vendor closure date | Same as a vacation, for a single date. |
| Vendor suspended (partial = no new orders; full = halts all) | Full: all unlocked deliveries are cancelled. Prepaid value of the rest of the period goes to wallet credit. Customers are asked to pick a new vendor (switch flow pre-opened). Partial: existing subscriptions continue, no new checkouts. |
| Vendor deactivates account | 14-day notice. Customers are prompted to switch, with remaining value as wallet credit at the end. |
| Plan archived | Existing subscribers keep the plan until the end of the current period, then are prompted to pick another plan (default: the vendor's closest plan by diet and price). |
| Vendor drops a zone | Subscribers in that zone are treated as "vendor deactivated" for those addresses. |

---

## 10. Extras (add-ons)

### 10.1 What

Extras let customers add small items to a meal delivery, for example "2 extra roti", "extra sabzi", "raita", "dessert" or "drink". They can be added:
- **once**, to a specific upcoming delivery (today's lunch, tomorrow's dinner), or
- **on a recurring basis**, to every delivery (or chosen weekdays) of a subscription, or
- to a Select order.

Extras come from the same vendor that prepares the delivery, and travel in the same bag.

### 10.2 Vendor side

- Vendor → Menu → Extras: create an extra with:
  - name, photo, description, price (gross), VAT category, allergens (EU 14 + admin extras), diet tags
  - max quantity per delivery (default 5)
  - available slots and weekdays
  - optional daily cap (portions per day)
  - status (active / paused)
- Extras count toward the vendor's daily capacity: each extra unit counts as a fraction of a portion, set per extra (default 0.25).
- Order cards show an amber **"+Extra"** badge with item names and quantities under the meal name. Forecast, kitchen sheet and ingredient planner include extras.

### 10.3 Customer side

- **Home → "Add to your next delivery":** up to 3 suggested extras from the vendor of the customer's next unlocked delivery (best sellers first). There's a "See all extras" link.
- **Calendar → day → Extras:** add or remove items and quantities for that delivery before cutoff.
- **Checkout / Profile → Subscription → Recurring extras:** choose items and quantities, and which weekdays. Included in the period price.
- **Select checkout:** an extras step after choosing the meal.
- Each extra shows price, allergens and the remaining daily availability ("Only 3 left today" when ≤ 20% of the daily cap is left).

### 10.4 Rules

- Allowed only before the delivery's cutoff. Locked after cutoff.
- Limited by `extras.max_items_per_delivery` (default 10 units total), each extra's max quantity, daily cap and vendor capacity.
- **Payment:**
  - Prepaid delivery: one-off extras are charged immediately (default saved method, or wallet first if the balance covers it). Recurring extras are included in the period price.
  - COD delivery: the amount is added to `codAmountDue` (subject to `cod.allowed_for.extras` and the COD max amount).
  - Company-paid delivery: the employee pays one-off extras personally (online or wallet). Recurring extras are not available for company plans unless company policy `allowExtras` is on (then billed to the company).
- Removing a one-off extra before cutoff → refund to wallet (or original method if the wallet is disabled). Skipping a delivery credits its extras too.
- Commission and VAT apply to extras exactly as to meals (each extra has its VAT category).
- The driver's load manifest lists extras per stop. Delivery proof covers the whole bag.
- Hidden entirely when `extras.enabled` is off for the city (the vendor Extras menu shows a short notice "Extras are currently disabled in your city").

### 10.5 Done when

A customer with a lunch subscription can add "2 × Extra roti" to tomorrow's lunch at 21:00 (before a 22:00 cutoff) and pay with their card. The vendor's order card for that delivery shows "+Extra: Extra roti × 2". The driver's manifest lists it. The receipt has a separate line with its VAT. Removing it at 21:30 refunds the wallet. Trying at 22:01 is refused with "Locked".

---

## 11. Select orders, deals and featured listings

### 11.1 Select (one-time meal, no subscription)

**What:** A frictionless way to order one meal for one slot. It's the gateway product that converts first-time visitors into subscribers. It needs no onboarding beyond address and phone.

**Rules:**
- Plans tab has a toggle: **Subscribe | Select**. Select flow: date (today … +`select.max_days_ahead`, default 2) → slot → available dishes and plans from vendors serving the address zone, filtered to remaining capacity → extras → checkout.
- Price = dish/plan price + extras + full delivery fee (no subscription discount). Checkout shows "One-time order — subscribe to save on delivery".
- Payment: online, wallet or COD (if allowed).
- The vendor must accept within `select.accept_timeout_minutes` (default 15, counted from payment, or from the vendor's opening time if ordered overnight), and no later than the vendor's cutoff for that delivery. Reject (with reason) or timeout → automatic full refund to the original method (COD: just cancelled) and a customer notification.
- After a Select order is delivered: push "Enjoyed it? Subscribe to [vendor] and get it every week — skip or swap anytime", deep-linking to checkout with the vendor and plan pre-selected. Conversion is tracked (`select_to_subscription`).
- Hidden when `select.enabled` is off.

### 11.2 Flash deals

**What:** A vendor discounts a dish for Select orders for a limited time.

**Rules:**
- The vendor creates a deal: dish, discount % (≤ `deals.flash.max_discount_pct`, default 40%), start/end time (same day or the next 3 days), maximum portions.
- The price preview shows the original price → deal price, a VAT note and the 30-day lowest price (Omnibus).
- Requires admin approval (MKT/CM) unless the vendor is flagged "trusted — auto-approve". Not actioned within 2 h → escalation to SA. Approved / rejected (with reason) → vendor notified.
- Live deals show a badge on the dish card and in a "Deals" strip on the Plans tab (Select mode). They count against capacity. The deal ends at the end time or when its portions are sold out.

### 11.3 Surprise box (anti-waste)

**What:** Vendors sell unsold portions at a discount, for same-day Select delivery.

**Rules:**
- The vendor lists a surprise box: number of boxes, discount % (≤ `deals.surprise_box.max_discount_pct`, default 60%), slot, close time, short description ("Chef's choice — vegetarian"), allergens it may contain.
- Self-serve (no approval). The vendor can end it early.
- Customer: Plans → Deals → Surprise boxes, with a countdown and "Only X left". Same checkout as Select (online, wallet or COD if allowed).
- Hidden when `deals.surprise_box.enabled` is off for the city.

### 11.4 Featured listings

**What:** Vendors pay to appear at the top of Plans results in a zone.

**Rules:**
- Admin sets per zone: number of featured slots (default 3) and price per week (`featured.price_per_week`, default 50 PLN).
- The vendor buys a week (Mon–Sun) in zones they serve. Payment comes from the earnings balance or a card. The platform invoices the vendor for the service at the platform-services VAT rate.
- Featured vendors show a gold "Featured" label at the top of results (still subject to all filters; a featured vendor that doesn't match the filters is not shown).
- The vendor sees impressions, plan opens and new subscribers during featured weeks.
- Hidden when `featured.enabled` is off.

---

## 12. Customer panel (`/app`) and public website (`/`)

**Navigation:**
- Mobile bottom tabs: **Home · Plans · Calendar · Orders · Profile**.
- Desktop: the same five as a left sidebar, with a top bar showing the address switcher, wallet balance and notifications bell.
- Logged-out visitors can browse the public site and Plans (read-only after entering an address or location). Login is required at checkout.

### 12.1 Public website

- **Pages:**
  - Landing: value proposition, how it works (3 steps), cities served, featured vendors in the visitor's city, Subscribe/Select CTAs
  - City pages
  - For vendors (recruitment → `/vendor/register`)
  - For drivers (earnings preview per vehicle type per city → `/driver/register`)
  - For companies (B2B → office application)
  - Help centre (FAQ)
  - Legal pages (Terms of Service, Terms of Sale, Privacy Policy, Cookie Policy) in the visitor's language
  - Gift redemption (`/gift/{code}`)
- **SEO:** server-rendered meta tags, sitemap, hreflang for languages, and structured data for the organisation and FAQs.
- **Cookie consent** on first visit (before any non-essential script loads):
  - Choices: Accept all / Reject non-essential / Manage (Essential always on; Analytics and Marketing off by default).
  - The preference is stored for 12 months, can be changed from the footer link "Cookie settings", and links to the Cookie Policy.
  - GA4 loads only with analytics consent, and only if `analytics.ga4.enabled` is on with a measurement ID set.

### 12.2 Onboarding (first use)

| Step | Content | Rules |
|---|---|---|
| Welcome | Brand intro "Your weekly food, automated", detected city badge ("Warsaw, Poland detected"), Get started / Log in | If the wrapper is outdated → update screen first (§5.2). |
| Location | Ask for location permission → reverse geocode → zone match ("Mokotów, Warsaw — we deliver here ✓"). Manual address entry with autocomplete as fallback, or if the permission is denied, or if `geo.auto_detect.enabled` is off. | Outside every zone → "We don't deliver here yet — leave your email and we'll tell you when we do" (demand capture). The customer cannot continue to subscription with an undeliverable address. |
| Goal | 4 cards: Eat healthy / Save time / Family meals / Fitness | Stored. Used for recommendations. Skippable. |
| Diet and allergies | Diet: No preference / Vegetarian / Vegan / Keto / Gluten-free (admin-editable list). Allergies: EU 14 + admin extras (multi-select). Budget per meal (slider). Calorie target (optional). "I prefer eco-friendly packaging" (only if badges are enabled). | Allergens filter out plans containing them (hard filter, with a toggle to show them anyway, marked red). |
| Schedule preview | Days preset (Mon–Fri / Mon–Sun / custom if enabled), preferred slot from the city's active slots (name, window, "order by" hint) | Not binding. Pre-fills plan filters and checkout. |
| Recommended plans | "AI Picks for you" (§17.5) with match %, plus a link to browse all. Toggle Subscribe / Select. | |
| Phone verification | Asked at checkout if not yet verified. | |

### 12.3 Home

| Element | Rules |
|---|---|
| **Next delivery card** (always first, above the fold) | Date, slot window, dish photo and name, vendor, address label, status. Payment hint ("Paid" / "Pay at door 32.00 PLN"). Actions: Skip · Swap · Extras · Change address · Track (when out for delivery: "Driver 1.2 km away — Track live →"). Locked state after cutoff. |
| Second delivery card | If there's another delivery today or tomorrow (for example dinner). |
| Delivery PIN | Shown big on the card when status = out for delivery and the proof method is PIN. |
| Add to your next delivery | Up to 3 extras suggestions (§10.3). Hidden if extras are off. |
| Tomorrow's menu | From the evening digest time (vendor type setting) once the menu is confirmed. |
| Subscription health / churn card | "We miss you" card when the churn rule triggers (§17.6), with the retention offer and quick actions: Swap meals · Pause · Talk to us. |
| Loyalty widget | Points balance and next reward. Hidden if loyalty is off. |
| Banners | Admin banners targeted by city or segment, scheduled, dismissible. |
| Action-required cards | Payment failed (pay or update) · COD disabled, choose a payment method · Slot discontinued, choose a new one · Vendor unavailable, choose a new vendor · Legal re-acceptance · Unpaid debt. Required ones block the relevant action until resolved. |
| No subscription yet | Hero card "Start your meal plan" + "Try a single meal (Select)". |

### 12.4 Plans

| Element | Rules |
|---|---|
| Mode toggle | **Subscribe** · **Select** (if enabled). Inside Subscribe: **Single maker** · **Family Box** (if enabled) · **Smart Rotation** (if enabled). **Deals** strip in Select mode (flash deals + surprise boxes, if enabled). |
| Address context | Results are always for the zone of the selected address (switcher at the top). Backend filtering is mandatory: never return vendors that don't serve the zone. |
| Search and filters | Text search (vendor, dish, plan). Chips: Diet, Goal, Price, Calories, Allergens-free, Slot, Delivers Sat / Sun (if weekend delivery is on), 🔥 Hot / ❄ Cold (per temperature display setting), badges (🌿 Eco packaging, Dietitian-certified → specialism sub-chips), Rating 4+. |
| Results | Featured first (gold label), then sorted by: Recommended (default) / Rating / Price / Newest. **Plan card:** photo, plan name, vendor, rating (count), price per delivery, kcal, diet tags, temperature badge, badges, weekend badge ("Sat ✓" / "Sun ✓" / "7 days"), match % (if recommendations are on), "Sold out today" (Select). |
| Sorting fairness | Ranking parameters are explained in a "How results are ranked" link (EU P2B / Omnibus transparency): featured placements are labelled as paid. |

### 12.5 Plan and dish detail

- Photo gallery, description, vendor block (name, type, rating, response rate, badges, kitchen bio).
- **Nutrition panel** per the nutrition display setting (calories / calories + protein / full macros). "Not provided" if missing.
- **EU allergens** as red badges, always shown, never hideable.
- Temperature badge. For cold meals, a reheating-instructions box. For hot: "Served hot — ready to eat on arrival".
- Packaging (if eco badge), dietitian certification (if any).
- **Menu preview:** the next `menu.preview_days` dates with dish names ("Menu coming soon" where not confirmed).
- Price per delivery and available slots and weekdays.
- Reviews (meal rating, comments, vendor responses).
- CTAs: Subscribe · Order once (Select) · Add to rotation (if building a rotation).

### 12.6 Checkout (subscription)

**Steps:**
1. **Configure:** plan(s), days, slot(s), start date, addresses per weekday, family members, rotation assignments, recurring extras, billing cycle (available cycles with savings shown).
2. **Review:**
   - per-period price breakdown: deliveries × price, extras, delivery fees, discounts
   - VAT summary per rate (if the visibility toggle is on; the final total is always shown)
   - "First week 50% off …" disclosure (trial)
   - promo code field
3. **Invoice:** Receipt (default) or Company invoice (company name, tax ID validated by format + VIES where applicable, address, billing email). It's pre-filled from the profile and can be saved as the default.
4. **Payment:** the allowed methods (§8.3), each with a short explanation. COD shows "Pay at the door for each delivery. Amount per delivery: X." Wallet toggle "Use wallet balance (X available)".
5. **Legal:** Terms of Sale checkbox (unticked, mandatory), link to the Privacy Policy. The subscribe button is disabled until it's checked.
6. **Confirm** → payment → success screen "You're subscribed! First delivery [date], [slot]" + add to calendar (.ics) + push permission prompt (if not yet granted).

- **Special instructions** field (subscription default) with an allergen reminder: "Allergies are filtered automatically; use this for preferences like 'no onions'".

### 12.7 Calendar

**What:** The subscriber control centre and the most important screen.

- Tabs **This week / Next week**. On desktop: a month grid + side panel. Today is highlighted. Shows `menu.preview_days` ahead.
- **Day card:** for each delivery that day: slot, vendor (rotation colour coding), dish, extras, address label, payment hint, status icon.
- **States:**
  - Scheduled (editable)
  - Locked 🔒 (after cutoff)
  - Skipped
  - Paused
  - Holiday (special icon + holiday name)
  - Vendor closed
  - Delivered ✓ (rate prompt)
  - Failed ✗
  - Menu coming soon 🔔
  - After subscription end (locked, greyed)
- Tap a day → action sheet: Skip / Unskip · Swap dish · Extras · Change address (this day) · Special instructions · Pause from this day. A countdown appears when cutoff is within 3 hours: "Changes close in 2h 10m".
- Skip counter and pause limits are always visible in the sheet.

### 12.8 Orders and live tracking

- **Orders list:** tabs **Upcoming** (next 7 deliveries + pending Select orders) and **Past** (all history with filters). Each row shows date, slot, vendor, status, amount, refund status ("Refund 18.00 PLN — processing / completed").
- **Order detail:**
  - Timeline (status history)
  - Content (boxes, extras)
  - Address, payment
  - Documents (download receipt or invoice, credit note)
  - Report a problem (§19.1)
  - Rate (24 h window), Tip (24 h window)
  - Vendor response to the customer's review
- **Live tracking** (status out for delivery, and `tracking.live.enabled`):
  - Full-screen map with the driver's moving marker (socket updates every `driver.gps_interval_sec`)
  - Route line, ETA badge refreshed every 30 s
  - Driver card (first name, vehicle, delivery rating if the visibility toggle is on) with a masked **Call** button
  - **Delivery PIN** shown prominently
  - "Arriving soon" push when the driver is within `tracking.arriving_soon_meters`
  - If live tracking is disabled: a status text timeline only ("Out for delivery — expected 12:40–13:00").
- A notification tap deep-links to the order and auto-opens tracking.

### 12.9 Profile

| Section | Content |
|---|---|
| Personal info | Name, phone (re-verify on change), email (verify), language, profile photo (optional). |
| Subscriptions | List of subscriptions → detail: plan(s), schedule, addresses per day, recurring extras, billing cycle, next billing date and amount, payment mode/method, status. Actions: **Change** (§9.6) · Pause · **Cancel** (≤2 taps) · Keep my subscription (when cancelling) · Restart. |
| Addresses | Up to 5 (Home, Office + 3 custom), each zone-validated on save, with delivery notes (floor, intercom code). Default address. |
| Diet and allergies | Same as onboarding. Changes apply immediately to filtering. Also shows the effect on active subscriptions: "Your current plan contains sesame — switch plan?" (warning, never auto-change). |
| Delivery proof preference | PIN / Photo (hidden if admin locked the method). |
| Payment methods | Saved methods per country, default method. |
| Wallet | Balance, history, top-up (if enabled). |
| Invoices and invoice preference | All documents, preference (receipt / company with details), billing email. |
| Notifications | Categories with sub-toggles (§20.2). Critical ones shown with a lock icon. Marketing email/push consent (GDPR, default off, timestamped). |
| Loyalty · Referral · Gift a subscription | Shown only if enabled (§17). |
| Office | "Switch to Office" if the identity is an office manager. "My company plan" if an employee. |
| Help and support | FAQ search, my tickets, new ticket. |
| Legal | Terms of Service, Terms of Sale, Privacy Policy, Cookie settings, accepted versions. |
| Delete my account | 2-step confirmation with the warning "Personal data is deleted within 30 days. Invoices are kept as required by tax law." Blocked while there is unpaid debt or an active prepaid period (the customer is asked to cancel first; the deletion request is then queued for the period end). Creates a GDPR ticket (§19.4). |
| Log out | Removes the device push token. |

---

## 13. Vendor panel (`/vendor`)

**Navigation:**
- Mobile bottom tabs: **Home · Orders · Menu · Earnings · More**.
- Desktop: sidebar with Home, Orders & Prep, Menu (Plans, Dishes, Menu calendar, Extras), Deals, Earnings & Statements, Reviews & Analytics, Forecast, Settings (Cutoffs & Capacity, Delivery days, Vacation & Closures, Profile, Documents & Badges, Bank, Staff, Notifications, Legal).
- **Vendor types:** Home cook, Cloud kitchen, Restaurant, Catering. Admin can enable or disable each type per city.

### 13.1 Welcome and registration

- Welcome page: 3 value points ("Keep 80–85% of the meal price" — the actual % comes from the commission settings for the type, "Delivery handled for you", "Full analytics"), Register, Log in. If registration is paused for the city or type → paused notice.
- **Registration wizard** (draft is saved between sessions):

| Step | Fields | Rules |
|---|---|---|
| 1. Basics | Kitchen / business name, owner name, phone (OTP), email, city, vendor type, zones served (map multi-select), slots offered | Only enabled types and zones are shown. |
| 2. Legal status | Options allowed by the country (§13.2.2): Registered business · Kitchen Partner-linked home cook · Small seller (home cook, unregistered small activity) | The available documents and the agreement depend on this. |
| 3. Documents | **Food business registration/licence (mandatory for all)**; owner ID; company registration and tax ID (registered business); Kitchen Partner contract (KP-linked); for home cooks: kitchen photos (≥2: workspace + storage) | Uploads go to private storage. Expiry dates are captured where applicable. Small sellers may submit *proof of application* for food registration if the country allows it (§13.2.2). |
| 4. Payout | IBAN (validated), account holder name | |
| 5. Optional profile | Bio, cover photo, eco packaging declaration (type + optional photo), specialism / dietitian certification application (§16.6) | |
| 6. Agreements | Vendor Agreement (or Small-Seller Agreement), self-billing authorisation, Privacy notice — checkboxes, logged | |
| Submit | → `pending_review`. Push + email on approval or rejection. | |

- **Rejection** always has a reason (≥20 characters). The vendor sees the reason, the flagged fields highlighted amber and the form pre-filled → resubmit.
- **Approval** → "Your kitchen is live!" push + email → guided setup checklist (create a plan, upload a menu for the next 10 days, set cutoffs, add extras).

### 13.2 Home cook legal models (multi-country)

#### 13.2.1 What

Home cooks often don't have a company. The platform supports the legal paths each country allows. All customer documents are always issued by the platform (§8.9), so the customer experience is identical whatever the cook's legal status.

#### 13.2.2 Legal statuses

| Status | Who | Documents | Settlement |
|---|---|---|---|
| **Registered business** | Any vendor type with its own company or sole-trader registration | Food registration, company registration, tax ID | Weekly self-billing statement. Vendor VAT shown if VAT-registered. |
| **Kitchen Partner-linked** (home cooks, if the country enables it) | Cook works under a registered Kitchen Partner company that holds the registrations and handles tax for its cooks | Food registration of the partner kitchen/cook, signed KP contract | Platform pays the **Kitchen Partner**, not the cook. Statements are issued to the KP. The KP–cook split is handled by the KP outside the platform (the cook sees "Paid via [KP name]"). Admin manages the Kitchen Partners list (§16.5). |
| **Small seller** (home cooks, if the country enables it — PL default on, DE/FR default off) | Cook selling under the country's unregistered small-activity regime | Kitchen photos (reviewed by admin before go-live), food registration (or proof of application if the country allows it; then the final document is due within `small_seller.registration_grace_days`, default 30 days, otherwise sales pause automatically) | **Monthly settlement statement** (1st of the month): gross sales, commission, net paid, "No VAT — seller not VAT-registered". Annual summary PDF in January for the cook's personal tax return. |

- **Small-seller income tracker:** the vendor's Earnings screen shows a monthly progress bar against the country's legal limit (`countries.smallSeller.monthlyLimit`, updated yearly by SA).
  - At `small_seller.warning_pct` (default 80%): amber warning to the cook, plus an admin alert in the city.
  - At 100%: red alert "You have exceeded the limit — register your business or link to a Kitchen Partner within 30 days".
  - The admin can send an "Upgrade notice" from the vendor profile. After 30 days without an upgrade, the account goes to review (CM decides).
- **In-app help for home cooks:** a step-by-step registration checklist per country (static CMS content) and downloadable hygiene-practice (GHP/GMP) templates per language, managed by WEB.
- **Status change** (for example small seller → registered business) is requested in Settings → Legal, uploads the new documents and needs admin approval. Statements switch from the approval date.

### 13.3 Home dashboard

| Element | Rules |
|---|---|
| Today | Deliveries today: total / subscription / Select, per slot. Live status counts (to prepare / ready / collected). |
| Cutoff countdown | Amber "Lunch cutoff in 1h 40m (10:00)" until cutoff. Shows pending Select orders to accept. |
| Next pickup | Assigned driver (first name, vehicle, rating), ETA, batch box count, PIN (after Mark ready). Visible after route planning. |
| Earnings today | Estimated net today (after commission). Food VAT shown separately if the vendor is VAT-registered. |
| Menu coverage | "Menu confirmed for 7 of next 10 days" — nudge if fewer than 7. Link to the menu calendar. |
| Tomorrow forecast | At the evening digest time: expected deliveries per dish + extras. Link to the forecast and ingredient plan. |
| Low stock alerts | Dishes or extras at ≥80% of their daily cap. |
| Alerts | Unacknowledged allergen notes, document expiring, rating threshold warning, small-seller limit, payout issues. |
| Notices | When an admin setting changed something the vendor uses (for example "Flash deals are currently disabled in your city"). |

### 13.4 Orders and preparation board

- **Orders list:** filter by date, slot, type (Subscription / Select / Family / with extras), status.
- **Order card:**
  - Customer alias ("Anna K."), zone, slot, dish(es), family sets (each labelled: "Set 1 — Ola — Keto"), **+Extra** badge with items
  - Temperature icon, type badge
  - Special instruction badge (red ⚠ Note for allergen keywords, amber otherwise)
  - Status
  - Never the customer's full name, phone or address.
- **Select orders:** Accept / Reject (with reason) buttons with a countdown to the acceptance deadline. Subscription deliveries are auto-accepted.
- **Preparation board** per slot and date: columns **To prepare → Preparing → Ready for pickup → Collected**.
  - Bulk actions: "Start preparing (all)", "Mark batch ready".
  - Individual status changes are allowed.
  - Every change is timestamped in the status history (used for disputes).
- **Mark batch ready** → the server generates the batch's collection PIN and pushes it to the assigned driver (vendor name, address, box count, PIN). The vendor screen shows "Batch A — PIN 7842 — show this to the driver" in large type (no copy button).
- **Batch collected** (driver entered the correct PIN) → the vendor is notified "Batch A collected by Jan at 11:52 — 8 boxes".
- **PIN regenerate:** available after 3 wrong attempts or after expiry (2 h). The old PIN becomes invalid.
- **Kitchen sheet:** printable / PDF per slot: dish totals, extras totals, family set labels, box labels with alias + zone + dish + allergen notes.

### 13.5 Special instructions (food safety)

- Instructions containing allergen keywords (admin-maintained keyword list per language, mapped to EU 14 allergens + extras) get a red badge. Others are amber.
- The vendor must tap **Acknowledged ✓** on each order with instructions. "Start preparing" for that order (and bulk start for a batch containing it) stays disabled until it's acknowledged.
- The acknowledgement is logged with staff user and timestamp, and is visible to CS in complaint tickets.

### 13.6 Menu management

- **Plans:** create or edit a plan:
  - name, description, photos
  - slots offered, price per delivery
  - diet tags, calorie target
  - temperature type (🔥 hot / ❄ cold — required if `temperature.required`; cold requires reheat instructions of up to 150 characters)
  - allergens (computed from the plan's dishes + manual additions)
  - status Draft / Active / Archived
  - The applicable VAT rate is shown.
- **Dishes:** library of dishes:
  - name, description, photos (≥1)
  - nutrition (kcal, protein, carbs, fat; optional fields per the nutrition display setting)
  - allergens (EU 14 mandatory selection, + admin extras)
  - diet tags, temperature type
  - recipe (ingredients with quantity + unit, used by the ingredient planner)
- **Menu calendar:** a Mon–Sun grid per plan for the next 4 weeks. For each date, choose the main dish and optional swap dishes. Copy week / repeat weekly pattern. Each date is Confirmed or Pending.
  - The customer calendar shows confirmed dishes. Confirming a date notifies subscribers who had "Menu coming soon".
  - A reminder push goes out 48 h before any delivery date that is still pending.
- **Extras:** §10.2.
- **Capacity and stock:**
  - Each plan, dish and extra can have a daily cap.
  - The vendor has an overall daily portion capacity (≤ the admin maximum for the vendor type).
  - Orders decrement availability automatically.
  - At cap: no new Select orders, new subscription checkouts for that date and slot are blocked ("Fully booked — next available [date]"), and admin sees it in the stock report.
  - The vendor can raise caps until cutoff.

### 13.7 Cutoffs, delivery days, vacation and closures

- **Cutoff per slot:** the vendor chooses a cutoff within the admin limits for their vendor type, and never later than the slot's latest cutoff. Defaults:

| Vendor type | Default cutoff | Allowed range |
|---|---|---|
| Home cook | Previous day 20:00 | Previous day 18:00–22:00 |
| Restaurant | Same day 10:00 | Same day 08:00–12:00 |
| Cloud kitchen | Same day 10:00 | Same day 08:00–12:00 |
| Catering | 2 days before, 18:00 | 1–3 days before |

  A delivery's `cutoffAt` = the vendor's cutoff for that slot on that date. A cutoff change applies only to deliveries not yet locked, and must be ≥ 24 h in the future.
- **Delivery days:** the weekdays the vendor delivers, per slot (Sat/Sun only where the slot allows weekends). Removing a day that has active subscribers requires confirmation: "12 subscribers have Saturday deliveries. They'll be asked to choose another day or vendor. Saturdays after [date + 14 days] are removed".
- **Vacation mode:** date range (start ≥ tomorrow).
  - Affected deliveries are not created (prepaid: end date extended, no charge).
  - Subscribers get push + email on activation; on the return day "Your kitchen is back".
  - City manager alerted ("find backup coverage").
  - Admin can force-end a vacation (exceptional, logged).
  - The vendor can end it early.
- **Closure dates:** single days off (holiday at the kitchen). Same effects as a vacation.

### 13.8 Earnings, payouts and statements

- **Balance:** available (delivered and past the refund window of 24 h) and pending.
- **Payouts:** next payout date and estimate (schedule from settings, default weekly Friday 17:00; minimum payout 50 PLN, otherwise rolls over).
  - "Request payout now" if `vendor.payout.on_request` is on.
  - Payout notification: amount, IBAN last 4, expected arrival.
- **Earnings:** this week and this month — gross food + extras sales, commission (rate shown explicitly, "Custom" if overridden), refunds/adjustments, featured-listing charges, net payable. 7-day bar chart.
- **VAT summary** (VAT-registered vendors): gross sales, food VAT, commission, net.
- **Transaction log:** deliveries, refunds, commission, featured purchases, payouts. CSV export.
- **Statements:** weekly self-billing statements (registered business) or monthly settlement statements + annual summary (small sellers), as downloadable PDFs.
- **Commission changes:** take effect from the next payout period with ≥15 days' notice (P2B Regulation). Push + email.

### 13.9 Reviews and analytics

- **Reviews:** customer alias, meal rating, overall rating, comment, date. The delivery rating is never shown to the vendor.
  - "Write a response" (≤280 characters, once per review, editable for 24 h, cannot delete — only admin can hide it).
  - The customer is notified of the response.
- **Analytics** (period: week / month / all time):
  - subscribers (dedicated / rotation / family), new and cancelled
  - retention %, churn %, meal rating trend, response rate
  - skip rate and **skip reasons**, top dishes, extras attach rate, Select conversions
  - auto-generated tips ("Customers skip most when the menu is uploaded late — confirm menus 7+ days ahead")
- The admin decides which metrics vendors see (`vendor.analytics.visible_metrics`). Competitor benchmarks are hidden by default.

### 13.10 Forecast and ingredient planner

- **Forecast** for tomorrow and the next 7 days:
  - confirmed deliveries per dish + extras (locked + scheduled)
  - estimated Select = 4-week average for that weekday × 1.1
- **Ingredient planner:** recipe × forecast count = ingredient totals in recipe units (pieces, grams, ml). Checklist with done ticks. Export shopping list (PDF, email, copy).
- An evening digest push at the vendor-type digest time (home cook 19:00, restaurant 20:00, catering 18:00): "Tomorrow: 19 deliveries — Rosół ×14, Pierogi ×10, Extra roti ×6".

### 13.11 Deals and featured

Vendor screens for flash deals (§11.2), surprise boxes (§11.3) and featured listings (§11.4), with live status, sales and results. Each section is hidden when its setting is off, with a notice in its place.

### 13.12 Profile and settings

- Kitchen name, bio, photos, opening hours (used for Select acceptance timing), zones, slots.
- **Documents:** status and expiry (green >60 days, amber 30–60, red <30). Upload renewals.
  - Food registration expiring → push + email at 30 days.
  - Expired → automatic suspension (no new deliveries are created; already-locked deliveries must still be fulfilled) until the renewal is approved.
- **Badges:** apply for eco packaging and dietitian-certified specialisms (§16.6), with status and expiry.
- **Bank account:** a change requires OTP + admin re-verification. Payouts are held until verified.
- **Staff accounts** (owner only).
- **Notification preferences** (non-critical types only).
- **Language.**
- **Legal:** current legal status, accepted agreements, status-change request.
- **Driver quick messages:** incoming messages appear as toasts with quick replies ("Ready in 5 min", "Ready now", "Running late ~10 min").
- **Deactivate account:** confirmation, 14-day notice (§9.8), and the admin is notified.

---

## 14. Driver panel (`/driver`) and dispatch

- **Navigation:** mobile bottom tabs **Home · Route · Earnings · Shifts · Profile**. The panel is always in dark theme, with large controls.
- **Vehicle types:** Bicycle, E-bike, Scooter, Car. Admin enables or disables each type per city.

### 14.1 Welcome and registration

- **Welcome page:** shows earnings potential per enabled vehicle type for the city (admin-editable ranges, for example "E-bike 28–35 PLN/h"), plus the benefits: weekly payouts, optimised routes, earnings dashboard. Join CTA. If registration is paused for the city or vehicle type, a paused notice replaces the CTA.
- **Registration**, 3 steps (draft is saved):
  1. **Personal** — name, phone (OTP), email, date of birth (must be ≥18), city, preferred zones, language.
  2. **Vehicle** — vehicle type (only enabled types are selectable).
  3. **Documents** — driven by the city's **document types** (§16.7). Defaults:

     | Document | Required for | Expiry tracked? | Reminder |
     |---|---|---|---|
     | ID / passport (front) | All | Yes | 30 days before |
     | Driving licence (front + back) | Scooter, car | Yes | 60 days before |
     | Vehicle registration | Scooter, car | Yes | 60 days before |
     | Vehicle insurance | Scooter, car | Yes | 60 days before |
     | Right-to-work / residence permit | Non-EU citizens | Yes | 30 days before |

     Also collected in this step: IBAN, legal status (sole trader with tax ID, or unregistered/other as the country allows), the Driver Agreement and the self-billing authorisation.
- On submit, the account goes to `pending_review`. A City Manager reviews **each document** and can approve it, reject it (reason required) or request a re-upload (gentler wording, same document). The driver is notified on every decision.
- The account activates only when all required documents are approved. On approval the driver gets: "Welcome! You're approved — choose your first shifts".

### 14.2 Shifts, availability and attendance

**What:** Drivers work scheduled shifts. Each shift is linked to one slot (§7.2). Planning depends on knowing who will show up.

**Rules:**

- **Shift planner** — two ways to fill shifts:
  - The driver sees available shifts for the next 14 days (per zone and slot, with remaining driver need) and books them.
  - A City Manager assigns shifts in Admin.
  - Weekend shifts appear only if weekend delivery is enabled.
- **Cancelling a shift** requires at least `driver.shift_cancel_notice_hours` notice (default 2 h). The City Manager is notified.
- **Availability confirmation** (`driver.availability_confirmation.required`, default on):
  - 24 h before a shift, the driver gets a push: "Confirm your Lunch shift tomorrow 11:15–14:15".
  - The driver confirms with one tap. A confirmation cannot be undone within 2 h of shift start.
  - If the shift is still unconfirmed 2 h before start, the City Manager is alerted. Admin's "Tomorrow's shifts" view shows confirmed ✓ / unconfirmed ⚠.
- **Planning input:** route planning only uses confirmed drivers. If confirmation is off, it uses all booked drivers.
- **Check-in:** going online during a booked shift window = checked in.
- **No-show:** if the driver is not online within `driver.no_show_minutes` (default 15) of shift start:
  - the shift is marked `no_show`,
  - their stops are reassigned automatically (§14.3),
  - the City Manager is alerted,
  - the minimum guarantee does not apply.
- **Attendance:**
  - Attendance rate = completed / booked shifts over the last 30 days. It is shown to the driver and to admin.
  - Below 80%, the driver is flagged in Admin.
  - Shift history shows Completed ✓ / No-show ✗ / Cancelled / Upcoming, with earnings for each shift.
- **Shift reminder:** a push 30 minutes before each shift.
- **Platform holidays** appear on the schedule as "Platform holiday — no shift".

### 14.3 Route planning and dispatch (backend)

**What:** The system plans every slot's deliveries centrally (a VRPTW-style optimisation). Drivers never pick orders — they follow the route they are given.

**Rules:**

1. **Planning time:** for each city × slot × date, planning runs `routing.plan_lead_minutes` after the slot's latest cutoff (in any case before shift start). At that point all deliveries for the slot are `locked`.
2. **Inputs:**
   - locked deliveries: pickup vendor, drop address, delivery window = slot window, box count, COD amount, cold flag;
   - confirmed drivers on the linked shift: zones, vehicle capacity, start position (zone centre or last location);
   - each vendor's pickup readiness time (slot start − pickup lead);
   - each driver's cash headroom (cash limit − cash balance);
   - the routing priority setting.
3. **Constraints:**
   - every drop happens inside the slot window;
   - each pickup happens before its drops;
   - box count stays within vehicle capacity;
   - total COD on a driver's route stays within their remaining cash headroom;
   - drivers work only in their assigned zones (cross-zone is allowed only when a zone has no capacity — the City Manager is warned).
4. **Output:**
   - `batches` (one per driver × vendor × pickup);
   - `routes` with an ordered list of stops, pickups and drops interleaved, each with an ETA.
   - Vendors immediately see their assigned driver and batches. Drivers get a push: "Your route is ready — 3 pickups, 14 drops".
5. **Unassignable deliveries** (no capacity) go to Admin → Live ops as red alerts so the City Manager can assign manually, add a driver, or extend a driver's route.
6. **Re-planning:**
   - triggered automatically by a no-show, a driver force-offline, or a driver who reports they can't continue;
   - stops that are not yet collected are redistributed;
   - affected drivers get "Route updated" and affected vendors get the new driver details.
7. **Manual reassignment:** City Manager / CS can drag stops between drivers in Live ops. The system re-sequences the route and notifies everyone affected.
8. **Solver:** use a route optimisation API (for example Google Route Optimization) or self-hosted OR-Tools behind a `RoutingService` interface, so the solver can be swapped. Distances and durations come from the routing provider with traffic.

### 14.4 Home (online / offline hub)

| Element | Rules |
|---|---|
| **Go Online / Go Offline** toggle (full width) | Going online is allowed only while the account is active, documents are valid, and the time is within a booked shift window from 30 min before start until the end. On going online, background location tracking starts (§5.4) and the screen keep-awake turns on. Outside a shift, the screen shows: "Your next shift: Lunch tomorrow 11:15". |
| Current shift | e.g. "Lunch shift 11:15–14:15 · Mokotów". |
| Active task card | Next stop (pickup or drop) with a one-tap Navigate button. |
| Today stats | Deliveries, earnings, tips (if enabled), delivery rating. |
| Cash card (amber) | Shown only if the city has COD. Displays cash held and the limit. Turns red above 80%. |
| Bonus progress | Shown only if a bonus programme is active, e.g. "22/30 deliveries this week → 150 PLN". |
| Guarantee status | Shown only if the minimum guarantee is enabled, e.g. "Guarantee 60 PLN · earned 48 PLN". |
| Cold meals banner | "❄ Cold meals in today's route — use an insulated bag", shown at shift start if the route has cold meals. |
| Admin messages | Force-offline reason, announcements. |

### 14.5 Route screen

- **Summary:** total stops, boxes, estimated finish time, and COD total to collect.
- **Ordered stop list:**
  - Pickup stops show a green **P**, the vendor name and the box count.
  - Drop stops show a blue **D**, the customer alias, zone, box count, and an amber "Cash X" tag for COD stops.
  - The next stop is highlighted with a **NEXT** badge.
- **Privacy:** the full drop address is shown only on the active drop stop.
- **Load manifest:** tap a pickup to see which box goes to which stop, e.g. "Box 3 → Anna K. (Ochota) — Keto Lunch + Extra roti ×2", and family sets with their labels.
- **Navigate** opens the native maps app through the bridge (or a Google Maps URL on web).
- **Message vendor** (only on an active pickup, if enabled): quick templates editable by admin:
  - On my way (5 min)
  - Arrived at pickup
  - Running late ~10 min
  - Order collected ✓
  - Can't find the entrance
  - Please confirm ready

  Vendor replies appear as chat bubbles. The thread is cleared after pickup and no history is stored.

### 14.6 Pickup (collection PIN)

**Rules:**

- The pickup screen shows: dark map, vendor card (name, address, batch, box count), and Navigate / masked Call buttons.
- If the vendor has not marked the batch ready, the screen shows "Waiting for [vendor] — they'll notify you when ready". It refreshes live by socket (polling fallback every 60 s) and shows the vendor's last status.
- **PIN entry:** 4 digit boxes, numeric keypad opens automatically, the cursor auto-advances, and the PIN submits on the 4th digit. The server verifies against Redis (key `collection_pin:{batchId}`, TTL 2 h, single use).
  - **Correct PIN:** the PIN is deleted, the batch's deliveries move to `collected`, the vendor is notified, and the next stop opens.
  - **Wrong PIN:** an error with haptic feedback. After **3 wrong attempts** input locks, admin and the vendor are alerted, and the vendor can regenerate the PIN.
  - **Expired PIN:** "PIN expired — ask the vendor for a new one".
- **Missing boxes:** the driver can mark a box as missing ("Box missing at pickup"). That delivery is flagged and the vendor and CS are notified. The rest of the batch can still be collected.

### 14.7 Delivery (proof of delivery, COD, failure)

- **Delivery screen:**
  - dark map to the customer with the route line, and an ETA that updates every 30 s;
  - customer card: alias, zone, full address, delivery notes, boxes, family set count, extras;
  - cold-meal note if applicable;
  - masked **Call** button;
  - amber **"Collect X cash"** card for COD stops.
- **Arriving soon:** when the driver comes within `tracking.arriving_soon_meters` (default 500 m), the customer automatically gets a push with the PIN (and SMS if configured). The driver sees "Customer notified ✓".
- **Proof method:**
  - If admin has locked the method, that method is used.
  - Otherwise the customer's preference (PIN or Photo) is used.
  - The **delivery PIN** is generated when the delivery becomes out for delivery: 4 digits in Redis with a 4 h TTL, sent to the customer by push + SMS and shown in the app.
- **PIN flow:** the driver asks the customer for the PIN and types it into 4 boxes.
  - Up to 3 attempts.
  - After 3 failures, photo proof is required and the delivery is flagged for review.
- **Photo flow:** the camera opens through the bridge (or a file input with capture on web). The driver takes a photo of the bag at the door, it is compressed and uploaded, and a thumbnail is shown for confirmation.
- **Cash (COD):** the driver taps **Cash collected (X)**. This is required before confirming.
- **Confirm delivered:**
  - The button is enabled only after proof (and cash, for COD).
  - On confirm: status `delivered`, timestamp and GPS are saved, cash is added to the ledger, driver earnings are credited, and the customer gets "Delivered — enjoy your meal! Rate your experience →".
- **GPS check:** if the delivery GPS is more than 500 m from the address, delivery is still confirmed but a fraud flag is created for admin review.
- **Failed delivery:** the driver taps **Can't deliver**.
  - **Reason** (required):
    - Customer not available
    - Wrong / incomplete address
    - Customer refused
    - Customer could not pay (COD only)
    - Unsafe or no access
    - Customer asked to reschedule
  - **Photo** of the door or location (required if `failed_delivery.photo_required`), with GPS and timestamp.
  - Optional note.
  - **What happened to the box:**
    - Holding (driver keeps it until the end of the route, then returns it to the vendor or disposes of it per city policy)
    - Left with neighbour (requires a note of who)
    - Returned to vendor
  - **Effects:**
    - The customer gets push + SMS: "We couldn't deliver your meal — tap to contact support".
    - A CS ticket `failed_delivery` is created with all evidence.
    - The driver gets `driver.failed_delivery_pay_pct` (default 50%) of the delivery fee for genuine attempts (GPS within 200 m of the address).
    - A customer-fault reason on a COD delivery adds a COD strike (§8.6).
    - The driver's rating is not affected.
  - **Resolution by CS:**
    - Customer-fault reasons: no refund by default (CS may grant one).
    - Platform, vendor or driver fault: full wallet credit or refund.
    - Same-day redelivery is out of scope; the customer is offered credit instead.

### 14.8 Earnings and cash

- **Tabs:** Today / This week / This month.
- **Totals:** total earned (deliveries + tips + bonus + guarantee top-up), with a breakdown by type.
- **7-day bar chart.**
- **Minimum guarantee:**
  - If enabled for the city, per completed shift: guarantee amount vs earned, e.g. "Guarantee 60 PLN · earned 48 PLN · top-up 12 PLN".
  - Applies only when the shift is completed (no no-show, online for at least 90% of the shift) and the driver accepted every assigned stop.
- **Bonuses:** tiers set by admin (target deliveries within a period → bonus amount, with a validity window). Progress is shown, and the driver gets "Bonus unlocked!" when a target is reached.
- **Tips:** listed per delivery, "100% yours".
- **Cash:** current cash held, limit, a ledger of collections / deposits / netting, and a "How to deposit" help sheet (hub address and hours, or bank transfer reference).
- **Payouts:**
  - Weekly schedule (default Friday).
  - Next payout estimate = earnings − cash held.
  - **Instant payout** (if enabled): fee shown upfront (default 0), minimum 50 PLN, and only if cash held is 0.
  - Payout history with statements (PDF). CSV export.
- **Payout notification:** "720 PLN earned · 85 PLN cash netted · 635 PLN sent to your bank".

### 14.9 Profile

- Personal info and photo.
- Vehicle details.
- **Documents**, each with an expiry colour (green >60 days, amber 30–60 days, red <30 days) and a renew upload.
- Bank account (changing it requires OTP and admin re-verification).
- Zones (read-only — "Contact your city manager to change zones").
- **Language:** changes the whole UI, push notifications and quick-message templates.
- **Notification preferences:** non-critical notifications only.
- Delivery rating and recent feedback (aggregated; the driver never sees customer comments).
- **Help and support:** report an issue on a specific delivery or shift, which creates a ticket with that context.
- Legal documents.
- Log out (stops tracking).

---

## 15. Office panel — B2B company accounts (`/office`)

### 15.1 What

Companies buy meals for their employees. Office managers manage employees and plans. Employees use the normal customer app. The company is billed once a month for what was delivered.

### 15.2 Company onboarding

**Rules:**

- Companies apply via "For companies" on the public site (or from the Profile of a logged-in customer). The application form collects:
  - company name and tax ID (format check, plus VIES where applicable);
  - address and city;
  - office delivery addresses (zone-validated);
  - billing email;
  - contact person;
  - estimated number of employees;
  - acceptance of the B2B terms.
- A Super Admin approves or rejects with a reason. On approval the SA sets:
  - discount tier (automatic by active employees, from `b2b.discount_tiers`, default 10+ = 10%, 20+ = 15%, 50+ = 20%, or a manual override);
  - credit limit;
  - payment terms (default 14 days);
  - company policy defaults.
- The office manager is invited by email (email + password, optional 2FA). A company can have several managers.

### 15.3 Office panel screens

| Screen | Content |
|---|---|
| Dashboard | Active employees, deliveries today, spend this month vs credit limit, discount tier badge (e.g. "B2B 15% off"), unpaid invoices. Quick actions: Add employee · Bulk plan · Invoices · Reports. |
| Employees | Table: name, email, office address/desk, plan, schedule, status (Invited / Active / Paused / Removed). Add an employee by invitation email (the employee accepts with an existing account or a new one). CSV import. Remove (subscriptions end after already-locked deliveries). |
| Plans | Choose plan + schedule + office address per employee, or a **bulk plan** for a selection (each employee gets their own company-paid subscription; employees whose allergies conflict are flagged for an individual choice). Employees can choose their own plan within an allowed list if policy allows. |
| Policy | Toggles: employees can skip · can swap dishes · can change their own plan within an allowed vendor/plan list · can add recurring extras billed to the company · monthly budget per employee (subscriptions are validated against it). |
| Invoices | Monthly consolidated invoices (PDF + e-invoice status), credit notes, payment status, overdue banner. |
| Reports | Deliveries per employee, per day and per vendor, skips, spend. CSV export. |
| Company settings | Company details, billing email, managers, office addresses. |

### 15.4 Rules

- **Payer:** company-paid subscriptions have `paymentMode = company`. They are postpaid: the company is billed for **delivered** deliveries only.
  - Skipped and cancelled deliveries are not billed.
  - A failed delivery is billed only if it was customer-fault and policy says so (default: not billed).
- **Employee experience:**
  - The plan shows "Paid by [Company]".
  - The employee can skip or swap per policy.
  - The employee cannot cancel (only managers can).
  - One-off extras are paid personally.
  - The employee can also hold personal subscriptions paid by themselves, within the max slots per day.
- **Credit control:**
  - When unbilled + unpaid amounts reach the credit limit, new deliveries stop being materialised and managers are alerted.
  - An invoice overdue by more than 7 days pauses the company account (`overdue`). Managers and SA are notified. It resumes automatically once paid (the Accountant marks it paid, or the bank reconciliation import does).
- **Tier discount:** applied to food on every company-paid delivery and shown on the consolidated invoice.
- Hidden entirely when `b2b.enabled` is off for the country (existing companies are told 30 days in advance).

---

## 16. Admin panel (`/admin`)

**Layout:** desktop-first sidebar layout with a global search (customer, order, vendor, driver, invoice number) and an alerts bell. Every list has filters, sorting, CSV export (subject to role) and saved views. Every screen respects role and city scope (§3.3).

### 16.1 Dashboard

- **KPI tiles**, scoped to the admin's cities:
  - active subscriptions;
  - deliveries today (by status);
  - on-time rate;
  - failed rate;
  - revenue today / MTD;
  - new subscribers / cancellations (7 days);
  - average ratings (meal / delivery);
  - drivers online vs needed.
- **Alerts panel**, in real time:

| Alert | Who sees it | One-click action |
|---|---|---|
| Unassigned deliveries | City Manager | Open Live ops |
| No-show / unconfirmed shift | City Manager | Contact driver |
| Collection PIN failures | City Manager, CS | Open batch |
| Failed deliveries | CS | Open ticket |
| Payment failures (attempt 2/3) | CS, Accountant | Open customer |
| Driver cash limit reached | City Manager, Accountant | Open driver cash |
| Vendor capacity reached | City Manager | Open vendor |
| Low stock | City Manager | Open stock report |
| Document expiring / expired | City Manager | Open profile |
| Rating thresholds (driver < 3.5 over 20+ rated deliveries; vendor < 3.8 over 50+ rated deliveries) | City Manager | Dismiss (reason) / Contact / Escalate to SA |
| Small-seller limit (vendor at warning %) | City Manager | Send upgrade notice |
| GPS mismatch flags | City Manager | Review |
| Flash deals awaiting approval | Marketing, City Manager | Approve / Reject |
| GDPR requests near SLA | CS, SA | Open task |
| B2B invoice overdue | Accountant | Open company |

  Every action taken on an alert is logged.

### 16.2 Live operations

- **City selector.**
- **Live map:** zones, vendors (with batch status colours), online drivers (moving markers, colour by status), delivery pins.
- **Timeline per slot:** planned → collected → delivered progress bars.
- **Routes panel:**
  - per driver: stops and ETA deviation;
  - drag-and-drop stop reassignment, re-optimise button;
  - add a driver to a slot;
  - force a driver offline (reason required, driver notified);
  - call driver / vendor (masked).
- **Unassigned queue.**
- **Failed deliveries queue.**
- **Cash-limit list.**

### 16.3 Orders and subscriptions

- **Search** by customer, ID, vendor, date, status, payment mode.
- **Subscription detail:** schedule, periods, payments, deliveries, changes history.
- **Delivery detail:** full timeline and status history, proof (PIN log / photo), GPS, special-instruction acknowledgement, rating, tickets.
- **CS actions** (all logged with a reason):
  - skip or unskip on behalf of the customer;
  - change address before cutoff;
  - cancel a subscription;
  - issue a credit or refund (within the CS limit);
  - resend the PIN;
  - mark a delivery as delivered with evidence (exceptional).
- **Manual order entry** (CS): create a Select order or a subscription for a customer on the phone, using the same `quote()` and rules. Payment is by a pay link sent by SMS/email, or COD if eligible.

### 16.4 Customers

- **Profile:** contact (partially masked by default; "Reveal" is logged), addresses, subscriptions, deliveries, wallet (with adjust ± and a reason), loyalty, referrals, tickets, payments and debt, segments.
- **Flags:** `codBlocked`, `subscriptionBlocked`, internal notes. COD strikes history.
- **GDPR:** data export (JSON/PDF of the customer's data, within 30 days) and deletion execution (§19.4).
- **Segments** (§17.7) assignment.

### 16.5 Vendors

- **Tabs:** Applications (pending) · Active · Suspended · Rejected · Kitchen Partners.
- **Application review:**
  - documents viewer (signed URLs);
  - kitchen photos for home cooks;
  - legal status;
  - approve, or reject with a reason (≥20 characters).
- **Vendor profile:**
  - documents with expiry;
  - legal status and small-seller tracker;
  - plans/menu coverage;
  - capacity;
  - ratings (meal) and response rate;
  - subscribers (dedicated / rotation / family);
  - payouts;
  - badges;
  - commission override (shown as "Custom");
  - vacation (force-end);
  - **suspend** — partial (no new orders) or full (halts everything; §9.8) — with a mandatory reason; reinstate;
  - trusted flag for flash-deal auto-approval;
  - hide a vendor review response (with reason);
  - send a bulk reminder (e.g. "Set temperature type on your dishes", "Confirm your menus").
- **Kitchen Partners:** create, edit and suspend Kitchen Partner companies (tax ID, registration, IBAN, contract), and view linked cooks.

### 16.6 Badges and certifications

- **Badge types** (SA): Eco packaging (subtypes: biodegradable, recyclable, paper, reusable) and Dietitian-certified with specialisms (Hashimoto/thyroid, pregnancy, low GI/diabetic, menopause; admin can add more). For each type, configure:
  - required documents;
  - whether verification is needed (`badges.eco.verification_required`, default on);
  - validity (`badges.dietitian.validity_months`, default 12).
- **Review queue:** approve or reject per vendor per badge (reason required).
  - Expiry reminder 60 days before.
  - An expired badge is removed automatically and the vendor is notified.
  - Customers see only active, verified badges.
- **Medical specialisms** are information for the customer, not medical advice. A standard disclaimer is shown on specialist plans.
- Hidden when `badges.enabled` is off (the customer filters disappear too).

### 16.7 Drivers

- **Tabs:** Applications · Active · Suspended · Document review queue.
- **Document types** (City Manager / SA): add, edit and retire document types per city — name per language, required for (all / specific vehicle types / non-EU), expiry tracking yes/no, reminder days. New types immediately appear in driver registration and profile. Active drivers get "New document required by [date]".
- **Driver profile:**
  - documents (approve / reject / request re-upload);
  - vehicle; zones (assign);
  - shifts and attendance rate;
  - delivery rating;
  - cash ledger;
  - earnings and payouts;
  - fraud flags;
  - **suspend** (permanent, reason required) or **force offline** (temporary, reason required); reinstate.
- **Shifts planner:** per city × zone × slot × date, needed vs booked vs confirmed drivers; assign or unassign; publish needs. A **Tomorrow's shifts** view shows confirmation status.

### 16.8 Support inbox

The unified ticket system (§19) for CS, with tabs: All · Complaints · Refunds · Failed deliveries · Payment failures · Driver issues · Vendor issues · **GDPR** (red badge, SLA countdown).

### 16.9 Finance

- **Payments:** search, status, provider reference, refund (within limits).
- **Refund approvals** above the CS limit.
- **Invoices:** all documents, search by number, download, resend, e-invoice transmission status and retry, and credit note creation (from a refund only).
- **Vendor payouts:** weekly payout run.
  1. The system drafts the payouts.
  2. The Accountant reviews (holds for unverified IBANs or open disputes).
  3. The Accountant approves.
  4. A bank file (SEPA XML) is exported or a provider payout API is called.
  5. Payouts are marked paid.
  6. Statements are generated.
- **Driver payouts:** same run, with cash netting.
- **Cash reconciliation:** list of drivers with cash held. Record a deposit (amount, method, reference) and the balance updates. Daily cash report.
- **Kitchen Partner payouts.**
- **B2B billing:** consolidated invoices, aging report, mark as paid, bank statement import (CSV/MT940) with auto-matching by invoice number.
- **VAT report:** per country per month, with sales by VAT rate (food, delivery, platform services), credit notes, and an export.
- **Daily summary card:** revenue, refunds, payment failures today / resolved / pending, cash outstanding.

### 16.10 Locations and logistics

Countries (§4.2), cities (with launch checklist), zones (polygon editor, delivery fee override), **slots and shifts** (§7.2), holidays (import → confirm, custom closures), delivery fee formula (§7.4), routing settings (§7.5), vehicle capacities, driver pay per delivery per vehicle type, minimum guarantee and bonus tiers.

### 16.11 Catalog oversight

- Diet tags list.
- Allergens: EU 14 (locked) + admin extras.
- Allergen keyword lists per language.
- Nutrition display level.
- Temperature label settings.
- Content moderation: hide a plan, dish or photo with a reason (the vendor is notified).
- **Low-stock / capacity report:** today's stock status sorted by % remaining.

### 16.12 Marketing and growth

- **Coupons:** create with code, % or amount (≤ ceiling), scope, validity, limits, budget. Usage stats.
- **Trial settings.**
- **Referral and loyalty settings** (§17).
- **Gift settings:** durations, expiry.
- **Retention offer.**
- **Banners:** image, text per language, link, city/segment targeting, schedule.
- **Push and email campaigns:** compose per language, target by segment (city, subscription status, plan diet, last order date, B2B, trial, custom segment), schedule, send a test, view stats.
  - Marketing messages go only to users with marketing consent.
  - Admin **force-notify** for operational notices (e.g. a platform outage) ignores preferences; this is limited to SA and logged.
- **Flash deal approvals.**
- **Featured listing prices and slots per zone.**
- **Segments:** rule-based (auto) or manual lists.

### 16.13 Content and legal (CMS)

- **FAQ / help centre:** articles per language and per panel (customer / vendor / driver / office).
- **Templates:** email / SMS / push per notification type and language. Variables are shown, a preview is available, and invoice legal fields are not editable.
- **Translations:** §4.4.
- **Legal documents:** §19.5.
- **Home cook help content:** registration checklists and GHP templates per country.
- **Driver/vendor recruitment page copy.**

### 16.14 Analytics and reports

- **Revenue and orders:** by city, zone, vendor type, slot, payment mode.
- **Subscriptions:** active, new, churned, retention cohorts, skip rate and reasons, cancellation reasons, health score distribution, rotation/family counts.
- **Conversion:** Select → subscription, trial → paid, checkout funnel.
- **Operations:** on-time %, failed % by reason, average delivery time, driver utilisation, attendance.
- **Quality:** ratings trends (meal / delivery / overall), complaint rate, vendor response rate.
- **Expansion demand map:** out-of-zone address attempts as a heatmap and list.
- **Stock / capacity:** sold-out frequency, capacity hits.
- **Bad debt report:** customers with ≥3 payment failures in 90 days, ≥3 refund requests in 60 days, any chargeback, or ≥1 COD strike. Shows amounts, last activity and a recommended action. Actions: add a note, COD block, subscription block, escalate.
- **Marketing:** coupon / referral / loyalty usage and cost.
- Every report can be filtered by date range and city, and exported to CSV.

### 16.15 Settings, integrations, users and audit

- **Settings registry UI (§21):** grouped by module. Each setting shows its current value per scope, inheritance, default, who can change it, effects, and change history with rollback. Settings locked by law (EU) are read-only and show a lock icon with the legal reference.
- **Integrations (SA):** payment providers per country, maps key, email, SMS, push (FCM), telephony, e-invoicing (KSeF etc.), GA4, object storage. Each has a "Test connection" button, masked secrets and rotation.
- **App wrapper settings:** minimum bridge version per app; store URLs.
- **Admin users:** invite, role, city/country scope, deactivate, reset 2FA.
- **Audit log:** filter by actor, action, entity and date. Read-only; export (SA).

---

## 17. Growth module

Each growth feature has its own on/off setting. When a feature is off, every entry point to it is hidden in every panel.

### 17.1 Loyalty points

**What:** Customers earn points for engagement and redeem them for wallet credit.

**Rules:**
- Default earning:

  | Event | Points |
  |---|---|
  | Delivered delivery | 10 |
  | Rating submitted | 5 |
  | 4-week streak with no skips | 50 |
  | Successful referral | 100 |

- **Redeeming:** points convert to wallet credit at `loyalty.redeem_rate` (default 100 points = 5 PLN), in steps of 100 points. Redemption requires the wallet to be enabled. If the wallet is off, redeeming is unavailable and earning continues.
- Earning and redeeming have separate on/off switches (for example, earn-only during launch).
- Points expire 12 months after they are earned (setting).
- Points from a delivery that is later refunded are reversed.
- **UI:**
  - Home widget showing the balance.
  - Profile → Loyalty screen: balance, how to earn, rewards, history.

### 17.2 Referral programme

**Rules:**
- Every customer has a unique code and a share link. Sharing uses the native share sheet through the bridge, or Web Share / copy link.
- **Referee:** gets `referral.referee_reward` (default 20 PLN) off their first paid subscription period or Select order. This is a promotional discount under the stacking rules (§8.10).
- **Referrer:** gets `referral.referrer_reward` (default 15 PLN) as wallet credit after the referee's first paid delivery is delivered.
- **Fraud checks.** No reward is given when any of these match:
  - same device
  - same payment card fingerprint
  - same address
  - self-referral
- Rewards are capped at `referral.max_rewards_per_month` per referrer (default 10).
- Referral stats screen: invited, signed up, subscribed, earned.
- MKT sets the amounts within an SA budget. Rewards stop automatically when the budget runs out.

### 17.3 Gift subscriptions

**Rules:**
- **Buying:** the buyer chooses a duration from `gift.durations` (default 1 week, 2 weeks, 1 month), the city, an optional plan or vendor ("let them choose" by default), the recipient's name, an optional email or phone, a personal message, and a delivery method:
  - email to the recipient
  - share link (WhatsApp or any app through the share sheet)
  - printable PDF
- Gifts are always prepaid online.
- **Redeeming:**
  1. The recipient opens `/gift/{code}`.
  2. They sign up or log in and verify their phone.
  3. They pick an address in a served zone, the plan, days, slot and start date.
  4. Checkout shows "Paid by gift".
  - Value rules: if the configured subscription costs less than the gift value, the difference goes to the recipient's wallet. If it costs more, the recipient pays the difference.
- The code expires after 90 days. An unredeemed gift is refunded to the buyer's wallet on expiry.
- A gift never auto-renews. Near the end, the recipient is offered a normal subscription.

### 17.4 Trial offer

See §9.3. MKT/SA set:
- discount percentage
- eligibility (new customers only; a minimum period length may be required)
- disclosure text per language

The trial is shown on recommended plans and at checkout.

### 17.5 AI recommendations ("AI Picks for you")

**What:** Personalised, rule-based plan ranking (phase 1). Event data is collected so a machine-learning model can be added later.

**Rules:**
- **Filter:** keep plans the customer can actually order:
  - vendor serves the customer's zone
  - plan offers the customer's slot
  - diet compatible
  - no excluded allergens
  - calories within ±15% of the target, if one is set
- **Score** (0–100):
  - 0.6 × normalised meal rating
  - 0.4 × normalised popularity (deliveries in the last 30 days)
  - +10 if the plan matches the customer's goal
  - +20% if the customer prefers eco packaging and the vendor has a verified eco badge (capped at 100)
- **Match %** shown on cards = the share of the customer's criteria that the plan meets (diet, allergens, calories, budget, slot). For example, "98% match".
- A green **"Matches your diet goal"** badge appears when the plan meets the calorie and diet targets.
- **Data collection:** store `recommendationEvents` (view, open, subscribe, skip, rate) together with the ranking context.
- **Settings:** hidden when `recommendations.enabled` is off. Also hidden when nutrition data coverage is below the admin's threshold. In both cases plans are ranked by rating.

### 17.6 Churn prevention

**Rules:**
- **Health score** per subscription, computed daily. It is High risk if any of these are true:
  - ≥ `churn.skip_threshold` skips in the last 14 days (default 2)
  - no delivery in the last 7 days while active
  - average meal rating below 3 over the last 5 ratings
  - a cancellation was started and then abandoned

  It is Medium risk if one weaker signal is present. Otherwise it is Low risk.
- **High risk** shows a "We miss you" card on Home with:
  - the retention offer (`retention.offer`: % off the next period or free delivery for 1 period; a promotional discount under the stacking rules; at most one per customer per 90 days)
  - recovery actions: Swap meals · Pause (up to the pause limit) · Talk to us (opens a support ticket chat)
- The cancel flow also shows the retention offer once, before final confirmation. It must never block or delay cancelling (≤2 taps rule still applies).
- Admin sees the health distribution and offer conversion in Analytics.

### 17.7 Segments and campaigns

**Rules:**
- **Segments** are built from rules or uploaded lists. Available rule fields:
  - city
  - subscription status
  - plan diet
  - billing cycle
  - payment mode
  - B2B employee
  - trial user
  - last delivery date
  - health score
  - language
- Segments are used for:
  - push, email and SMS campaigns (marketing consent required)
  - banners
  - coupon eligibility
- **Campaign flow:** compose → choose segment → preview recipient count → schedule → send. Track sent, opened and converted.
- Frequency cap: at most 1 marketing push per user per day (setting).

---

## 18. Ratings and reviews

**Rules:**
- **When:** after a delivery is delivered, the customer can rate it within 24 h. The prompt appears in the delivered notification, on Home and in the order detail. After 24 h the option disappears.
- **What the customer rates.** If `ratings.separate_categories` is on, there are three ratings (1–5 stars):
  - **Meal quality**: feeds the vendor's rating
  - **Delivery experience**: feeds the driver's rating
  - **Overall**: feeds platform analytics

  If the setting is off, there is a single overall rating, which feeds both the vendor and the driver.
- One optional comment of up to 200 characters. The vendor sees it. The driver never sees comments.
- **Editing:** a rating can be edited once, within 24 h of first submission. The original and the current rating are both stored.
- **Who sees what:**

  | Viewer | Sees |
  |---|---|
  | Vendor | Meal + overall ratings and the comment. Never the delivery rating. |
  | Driver | Their aggregate delivery rating and count only. |
  | Customer | Vendor meal rating and count on listings. Driver rating on the driver card only if the visibility toggle is on. |

- **Vendor responses:** see §13.9. Responses are shown under the review in the customer's order detail and on the vendor page. Admin can hide a response (with a logged reason).
- **Threshold alerts:** daily check (§16.1):
  - driver: average < 3.5 over 20+ rated deliveries
  - vendor: average < 3.8 over 50+ rated deliveries
- Low ratings (≤2 on any category) automatically create a low-priority CS ticket so CS can follow up.

---

## 19. Support, refunds, GDPR and legal documents

### 19.1 Help and tickets (all panels)

**Rules:**
- **Help centre:** searchable FAQ per panel and language, managed in the CMS.
- **Customer "Report a problem"** on a delivery, with these categories:
  - Missing item
  - Wrong item
  - Quality issue
  - Allergen issue (high priority)
  - Late
  - Not delivered
  - Driver behaviour
  - Payment issue
  - Other

  The customer can attach photos. The ticket carries the delivery context automatically.
- **Vendor and driver support:** "Report an issue" on a specific order, batch or shift, plus general tickets.
- **Ticket thread:** messages between the requester and CS, with a reply notification (push + email). Status flow: New → In progress → Waiting for customer → Resolved → Closed. A ticket auto-closes 7 days after it is resolved.
- **SLA timers by type** (defaults):

  | Ticket type | SLA |
  |---|---|
  | Allergen issue | 1 h |
  | Not delivered | 2 h |
  | Other | 24 h |
  | GDPR deletion | 30 days |

- **CS resolution actions** inside the ticket (all logged):
  - refund (to the original method or wallet)
  - credit
  - redelivery credit
  - apologise template
  - escalate (to ACC or SA)
  - contact vendor or driver (masked)
  - block COD
  - add note

  The vendor is notified when a complaint is filed against their order ("CS is reviewing").

### 19.2 Refund rules

See §8.11. Each refund on a ticket shows the amount, destination, credit note link and status.

### 19.3 Complaint consequences

**Rules:**
- **Vendor-fault complaints** (missing, wrong or quality issue, confirmed by CS):
  - The refund is charged back to the vendor's next payout.
  - Charge-backs can be disputed by the vendor within 7 days, through a vendor ticket.
- **Driver-fault complaints:** recorded on the driver profile. No automatic deduction; CM/ACC decide.

### 19.4 GDPR (data subject rights)

**Rules:**
- **Export:** the customer requests an export in Profile → Privacy. CS or the system delivers it within 30 days as JSON + PDF, sent by email link.
- **Deletion:**
  1. The customer taps Delete my account (2 steps).
  2. A `gdpr_deletion` ticket is created with a 30-day SLA.
  3. CS runs **Execute deletion**, a single server action that:
     - deletes or nulls PII: name, email, phone, addresses, payment tokens, device tokens, photo, loyalty points, notification preferences
     - replaces the customer reference on orders with `ANON_{8 digits}`
     - anonymises ratings and comments
     - keeps invoices as required by law (stored documents are retained, hidden from product UIs)
     - revokes sessions
     - sends a confirmation email to the address on file, before the address is deleted
  4. CS completes a checklist in the ticket.
  - If the ticket is not completed within 25 days, it auto-escalates to the Super Admin. The 30-day deadline is enforced and visible.
- **Consent:** cookie consent (§12.1), marketing consent (opt-in, timestamped, revocable in one tap), legal acceptances.
- **Processors list and data retention policy** are published in the Privacy Policy. Inactive customer accounts are anonymised after 3 years of inactivity (setting).

### 19.5 Legal document management

**Rules:**
- **Document types:**
  - Terms of Service
  - Terms of Sale (consumer)
  - Privacy Policy
  - Cookie Policy
  - Vendor Agreement
  - Small-Seller Agreement
  - Self-billing Agreement
  - Driver Agreement
  - B2B Terms
- Each document is versioned per country and language: rich text, effective date, `requiresReacceptance`, status Draft / Published.
- **Versions are append-only.** History is viewable and shows which version every user accepted.
- **Language fallback:** if a document doesn't exist in the user's language, use the country's default language, then English.
- **Re-acceptance:** when a published version has `requiresReacceptance` on, affected users (by role and country) see a blocking acceptance modal on their next app open. Effects of not accepting:
  - Vendors and drivers cannot go online, mark ready or receive new orders until they accept.
  - Customers can still view their data but cannot make purchases or changes.
- Acceptances are logged with user, document, version, timestamp and IP.
- A dashboard shows accepted vs pending counts per document version.
- Only WEB and SA can edit or publish legal documents.

---

## 20. Notifications

### 20.1 Channels and rules

**Rules:**
- **Channels:**
  - Push: FCM, web push or native through the bridge
  - Email
  - SMS
  - In-app notification centre (bell, last 90 days)
- **Language:** every message is rendered in the recipient's language, falling back to English. City launch is blocked if keys are missing (§4.4).
- **Payload:** every push carries `deeplink` and `type`. Tapping it opens the right screen.
- **Who can turn things off:**
  - Admin can disable any **non-critical** notification type globally or per city (`notifications.type.{key}.enabled`).
  - Users can disable non-critical categories in their preferences.
  - **Critical** types cannot be disabled by anyone. They show a lock icon in preferences.
- **SMS** is used only where listed below: OTP, delivery PIN, failed delivery and payment failure (optional). Each SMS type has an admin on/off switch except OTP.
- **Quiet hours:** marketing pushes are never sent between 21:00 and 08:00 local time. Operational notifications are always sent.
- **Admin force-notify** (SA only) sends an operational broadcast that ignores user preferences. It is logged.

### 20.2 Customer notification categories (preferences UI)

| Category | Sub-types (toggleable unless 🔒) |
|---|---|
| Delivery updates | Out for delivery 🔒 · Arriving soon + PIN 🔒 · Delivered 🔒 · Failed delivery 🔒 · Driver assigned |
| Subscription | Tomorrow's menu · Menu confirmed for a "coming soon" day · Skip/pause confirmations · Renewal reminder 🔒 · Payment failed 🔒 · Subscription cancelled/ended 🔒 · Price change 🔒 · Slot/vendor change required 🔒 · Holiday notices |
| Account and money | Refund updates 🔒 · Invoices 🔒 · Wallet credits · Loyalty points · Referral rewards |
| Promotions (marketing consent required) | Deals · Campaigns · Retention offers |

### 20.3 Notification catalogue

Legend: P = push, E = email, S = SMS. 🔒 = critical (cannot be disabled).

**Customer**

| Trigger | Channels | Text (EN reference) |
|---|---|---|
| OTP requested | S 🔒 | "Your DailyMealBox code: 123456" |
| Subscription activated | P+E 🔒 | "You're subscribed! First delivery [date], [slot]." |
| Tomorrow's menu (evening digest time, only if the menu is confirmed) | P | "Tomorrow: [dish] from [vendor]. Want extras? →" |
| Menu confirmed for a pending day | P | "Your [date] meal is set: [dish]." |
| Out for delivery | P 🔒 | "Your meal is on the way. PIN: 7234" (+ COD: "Please have 32.00 PLN ready") |
| Delivery PIN | S 🔒 (if PIN proof) | "Your delivery PIN: 7234" |
| Arriving soon | P 🔒 | "Your driver is less than 500 m away. PIN: 7234" |
| Delivered | P 🔒 | "Delivered — enjoy! Rate your meal →" |
| Failed delivery | P+S 🔒 | "We couldn't deliver your meal. Tap to contact support." |
| Select order accepted / rejected / expired | P 🔒 | "Your order was accepted" / "…couldn't be accepted — full refund issued" |
| Skip / pause / change confirmed | P (in-app always) | "Skipped [date]. 18.00 PLN added to your wallet." |
| Renewal reminder (non-auto methods, 3 days before) | P+E 🔒 | "Pay for your next week to keep your meals →" |
| Annual renewal reminder (30 days before) | E 🔒 | "Your annual plan renews on [date]." |
| Payment failed (attempt 2) | P+E 🔒 (+S optional) | "Your payment failed — update your payment method." |
| Subscription on hold (attempt 3) | P+E 🔒 | "Subscription paused — payment failed." |
| Subscription resumed | P 🔒 | "Payment received — your subscription is active again." |
| Cancellation confirmed | P+E 🔒 | "Your subscription ends on [date]. N deliveries left." |
| Price change notice | P+E 🔒 | "[Vendor] updated [plan] from X to Y from [date]." |
| Slot discontinued | P+E 🔒 | "Your [slot] slot ends on [date] — choose a new one." |
| Vendor vacation / closure | P+E | "[Vendor] is closed [dates]. Your plan is extended — no charge." |
| Vendor back | P | "[Vendor] is back — deliveries resume today." |
| Vendor unavailable (suspended / deactivated) | P+E 🔒 | "[Vendor] is no longer available. Credit added — choose a new kitchen." |
| COD disabled / COD blocked | P+E 🔒 | "Cash payment is no longer available — add a payment method." |
| Holiday notice (7 days and 3 days before) | P+E | "No deliveries on [date] ([holiday]). Next delivery: [date]." |
| Refund processing / completed | P+E 🔒 | "Refund of X is being processed / completed." |
| Invoice issued | E 🔒 | "Your invoice [number] is ready." |
| Vendor responded to your review | P | "[Vendor] responded to your review." |
| Ticket reply | P+E 🔒 | "Support replied to your request." |
| Referral reward | P | "You earned 15 PLN — [name] subscribed!" |
| Loyalty points earned / reward available | P | "+10 points" (batched daily) |
| Gift received | E/link | "[Name] sent you a meal gift!" |
| Gift ending | P+E | "Your gift ends on [date] — continue with your own plan?" |
| Retention offer | P (marketing) | "We miss you — 20% off your next week." |
| Legal re-acceptance required | In-app 🔒 | Blocking modal. |
| Account deletion completed | E 🔒 | "Your data has been deleted." |

**Vendor**

| Trigger | Channels | Text |
|---|---|---|
| Application approved | P+E 🔒 | "Your kitchen is live! Complete your menu setup." |
| Application rejected | P+E 🔒 | "Application not approved. Reason: [reason]. Tap to resubmit." |
| New subscriber | P | "New subscriber! Anna K. joined [plan]." |
| Subscriber cancelled | P | "A subscriber cancelled [plan]." |
| Subscriber skipped | P | "Anna K. skipped [date] — prep count updated." |
| New Select order (accept within N min) | P 🔒 | "New order for [date] [slot] — accept within 15 min." |
| Extra added to a delivery | P (batched 15 min) | "+Extra: Extra roti ×2 for Anna K. tomorrow." |
| Cutoff in 2 h | P | "Lunch cutoff in 2 hours (10:00)." |
| Evening digest / forecast | P | "Tomorrow: 19 deliveries — Rosół ×14, Pierogi ×10." |
| Menu not confirmed (48 h before) | P+E | "Confirm your menu for [date]." |
| Driver assigned | P 🔒 | "Jan (e-bike ★4.9) arrives ~11:45 for 22 boxes." |
| Batch collected | P | "Batch A collected by Jan at 11:52 — 8 boxes." |
| PIN failures (3) | P 🔒 | "Driver entered a wrong PIN 3× — generate a new PIN." |
| Complaint filed | P | "A complaint was filed for order #… — CS is reviewing." |
| Review received / low rating | P | "New review: ★★★★☆" |
| Flash deal approved / rejected | P 🔒 | "Your flash deal is live!" / "Rejected: [reason]." |
| Payout processed | P+E 🔒 | "2,480 PLN sent to PL61****." |
| Commission change (15 days' notice) | P+E 🔒 | "Your commission changes to 18% from [date]." |
| Document expiring (30 days) / expired → suspended | P+E 🔒 | "Your food registration expires on [date]." |
| Small-seller limit warning / exceeded | P+E 🔒 | "You've reached 80% of the monthly small-seller limit." |
| Vacation activated / ended | P+E 🔒 | "Vacation active [dates] — 34 subscribers paused." |
| Platform holiday (7 days before) | P+E | "Platform closed [date]. No orders." |
| Driver quick message | P | "Jan: Arrived at pickup." |
| Badge approved / expiring / expired | P+E | "Your Eco badge is live." |
| Legal re-acceptance | In-app 🔒 | Blocking modal. |

**Driver**

| Trigger | Channels | Text |
|---|---|---|
| Application / document approved / rejected / re-upload requested | P+E 🔒 | "Your [document] was rejected: [reason]. Please upload again." |
| New document type required | P+E 🔒 | "Please upload [document] by [date]." |
| Shift confirmation request (24 h before) | P | "Confirm your Lunch shift tomorrow 11:15 →" |
| Shift reminder (30 min before) | P | "Lunch shift starts in 30 min." |
| Route ready | P 🔒 | "Your route is ready — 3 pickups, 14 drops." |
| Route updated | P 🔒 | "3 stops added — route re-optimised." |
| Vendor batch ready + PIN | P 🔒 | "Maria's Kitchen is ready — 8 boxes. Tap to navigate." (the PIN is shown on the vendor's screen; the driver enters it) |
| Vendor reply | P | "Maria's Kitchen: Ready in 5 min." |
| Cash at 80% / at limit | P / P 🔒 | "Cash 400/500 PLN" / "Cash limit reached — deposit to receive cash orders." |
| Bonus unlocked | P | "Bonus unlocked! 150 PLN added." |
| Payout processed | P+E 🔒 | "720 PLN earned · 85 PLN cash netted · 635 PLN sent." |
| Licence / document expiring / expired → suspended | P+E 🔒 | "Your licence expires in 60 days." |
| Force offline | P 🔒 | "You were taken offline by admin: [reason]." |
| No-show recorded | P 🔒 | "You missed your Lunch shift today." |
| Platform holiday | P | "No shift on [date] — platform holiday." |
| Legal re-acceptance | In-app 🔒 | Blocking modal. |

**Office manager**

| Trigger | Channels | Text |
|---|---|---|
| Company approved / rejected | E 🔒 | — |
| Employee accepted invitation | E | — |
| Monthly invoice issued | E 🔒 | — |
| Invoice overdue / account paused | E 🔒 | — |
| Credit limit at 80% / reached | E 🔒 | — |

**Admin** (in-app alerts + optional email digest): every alert listed in §16.1.

---

## 21. Settings registry

**How to read this section:**
- **Scope** is the lowest level a setting can be set at: P = platform, C = country, Ci = city, Z = zone.
- **Who** is the admin role that can change it (§3.3). SA can always change everything.
- 🔒 = locked by law or core design. It is shown in the UI but cannot be changed.
- Money defaults are for Poland. At country setup, set EUR equivalents (seed values: PLN ÷ 4.3, rounded).
- Every setting change is audited and can be rolled back for 30 days.

### 21.1 Access and registration

| Key | Scope | Default | Who | Effect across panels |
|---|---|---|---|---|
| `auth.phone_otp.enabled` | Ci | on | SA | Customer login option. The safety lock stops you disabling the last remaining method. |
| `auth.email.enabled` | P | on | SA | Same as above. |
| `auth.google.enabled` / `auth.apple.enabled` | P | on | SA | Same as above. |
| `registration.customer.paused` | Ci | off | SA, CM | Sign-up blocked in this city. Existing users are unaffected. |
| `registration.vendor.paused` | Ci × vendor type | off | SA, CM | The vendor register page shows a paused notice. |
| `registration.driver.paused` | Ci × vehicle type | off | SA, CM | The driver register page shows a paused notice. |
| `vendor_types.enabled` | Ci | all on | SA | Hides the type in registration, Plans filters and rotation. Existing vendors of a disabled type need a CM decision (warning shown). |
| `vehicle_types.enabled` | Ci | all on | SA, CM | Affects driver registration and routing capacity. |
| `vendor.approval_required` | P | on 🔒 | — | New vendors must be manually approved. |
| `admin.2fa_required` | P | on 🔒 | — | |

### 21.2 Geography and logistics

| Key | Scope | Default | Who | Effect |
|---|---|---|---|---|
| `geo.auto_detect.enabled` | Ci | on | SA | Onboarding uses GPS. If off, the customer picks an address manually. |
| `weekend_delivery.enabled` | Ci | off | SA, CM | Allows Sat/Sun on slots. This then enables vendor weekend days, the customer weekend filter and weekend driver shifts. |
| `slot.deactivation_grace_days` | P | 14 | SA | §7.2 |
| `slot.pickup_lead_minutes` | Ci | 45 | SA, CM | Shift start and vendor ready time. |
| `delivery_fee.base` | Ci (Z override) | 3 PLN | SA, CM | Customer quote, invoices. |
| `delivery_fee.per_km` | Ci | 1.5 PLN | SA, CM | Same as above. |
| `delivery_fee.free_over_value` | Ci | 50 PLN | SA, CM | Same as above. |
| `delivery_fee.subscription_discount_pct` | Ci | 30 | SA | Subscription deliveries vs Select orders. |
| `routing.priority` | Ci | balanced | SA, CM | Route planner. |
| `routing.plan_lead_minutes` | Ci | 15 after the slot's latest cutoff | SA, CM | When routes are planned. |
| `routing.vehicle_capacity` | Ci × vehicle | 15/20/30/60 | SA, CM | Route planner. |
| `tracking.live.enabled` | Ci | on | SA, CM | Customer map tracking. If off, a status timeline only. Admin live map always works. |
| `tracking.arriving_soon_meters` | Ci | 500 (200–1000) | SA, CM | Arriving-soon push trigger, driver "Customer notified". |
| `driver.gps_interval_sec` | P | 5 (3/5/10) | SA | Bridge tracking interval, socket throttle. |
| `proof.method` | Ci | customer_choice (default PIN) | SA, CM | `customer_choice` / `pin` / `photo`. If locked to one method, the customer preference is hidden. |
| `failed_delivery.photo_required` | Ci | on | SA, CM | Driver failure flow. |
| `masked_calls.enabled` | Ci | on | SA | Masked Call buttons (customer↔driver, driver↔vendor). If off, there is no call button and in-app support is used instead. |
| `driver.messages.enabled` | Ci | on | SA, CM | Driver↔vendor quick messages. Templates are editable. |
| `holidays.auto_import` | C | on (needs confirmation) | SA | Yearly import of pending holidays. |

### 21.3 Catalog and menu

| Key | Scope | Default | Who | Effect |
|---|---|---|---|---|
| `allergens.eu14` | P | 🔒 always shown | — | Badges everywhere. Vendors must declare them. |
| `allergens.extra` | P | [] | SA | Extra allergens available to vendors, filters and keywords. |
| `nutrition.display_level` | P | full | SA | `calories` / `calories_protein` / `full`. Changes vendor fields and customer panels. |
| `temperature.display` | Ci | both | SA, CM | `both` / `hot_only` / `cold_only` / `hidden`. Controls badges and filter chips. |
| `temperature.required` | P | on | SA | A dish or plan can't be published without a temperature. Cold dishes require reheat instructions. |
| `menu.preview_days` | P | 10 | SA | Materialisation horizon, calendar range, vendor menu-coverage nudges. |
| `capacity.max_per_day` | P × vendor type | home 50 · restaurant 500 · cloud 300 · catering 1000 | SA | The vendor's capacity limit. CM is alerted when a vendor hits it often. |
| `extras.enabled` | Ci | on | SA, CM | §10. Everything extras-related is hidden when off. |
| `extras.max_items_per_delivery` | P | 10 | SA | |
| `badges.enabled` | P | on | SA | §16.6 |
| `badges.eco.verification_required` | P | on | SA, CM | If off, a self-declared eco badge shows immediately. |
| `badges.dietitian.validity_months` | P | 12 | SA | |
| `badges.dietitian.applications_open` | Ci | on | SA, CM | |
| `recommendations.enabled` | P | on | SA | AI picks, match %, goal badges. |
| `recommendations.min_nutrition_coverage_pct` | P | 30 | SA | Recommendations are auto-hidden below this coverage. |

### 21.4 Subscriptions

| Key | Scope | Default | Who | Effect |
|---|---|---|---|---|
| `billing_cycles.weekly` | — | on 🔒 | — | Core product. |
| `billing_cycles.fortnightly` | C | off | SA | Checkout options, change flow. |
| `billing_cycles.monthly` | C | on | SA | Same as above. |
| `billing_cycles.annual` | C | off | SA | Same as above. Prepaid only. |
| `annual.discount_pct` | C | 17 | SA | |
| `schedule.custom_days.enabled` | Ci | off | SA | The customer can pick any weekdays. |
| `schedule.per_day_slots.enabled` | Ci | off | SA | A different slot per weekday. |
| `schedule.max_slots_per_day` | Ci | 2 | SA | "Add a delivery slot" limit. |
| `subscription.start_date_max_days_ahead` | P | 14 | SA | |
| `skip.max_per_month` | Ci | 2 (0 hides, −1 unlimited) | SA, CM | Calendar skip button and counter. |
| `skip.compensation` | C | wallet_credit | SA | `wallet_credit` / `extend_end_date`. Forced to `extend_end_date` if the wallet is disabled. |
| `pause.max_days` | Ci | 7 | SA, CM | Pause picker, churn recovery action. |
| `price_change.notice_days` | P | 7 | SA | Vendor price changes. |
| `rotation.enabled` | Ci | off | SA, CM | §9.1 |
| `rotation.max_makers` | P | 5 (min 2 🔒) | SA | |
| `rotation.min_days_per_maker` | P | 1 | SA | |
| `rotation.allowed_vendor_types` | Ci | all | SA, CM | |
| `family_box.enabled` | Ci | on | SA | |
| `family_box.max_members` | P | 4 | SA | |
| `family_box.discount_pct` | C | 0 | SA | |
| `trial.enabled` | C | off | SA, MKT | |
| `trial.discount_pct` | C | 50 | SA, MKT | |
| `cancel.ui_max_taps` | P | 2 🔒 | — | EU law. |

### 21.5 Select, deals and featured

| Key | Scope | Default | Who | Effect |
|---|---|---|---|---|
| `select.enabled` | Ci | on | SA, CM | Select toggle, deals strip, vendor accept flow. |
| `select.max_days_ahead` | Ci | 2 (max 7) | SA, CM | |
| `select.accept_timeout_minutes` | P | 15 | SA | Auto-refund on timeout. |
| `deals.flash.enabled` | Ci | on | SA, MKT | Vendor deals screen, customer badges, admin approvals. |
| `deals.flash.max_discount_pct` | C | 40 | SA | |
| `deals.flash.approval_required` | Ci | on (trusted vendors exempt) | SA, MKT | |
| `deals.flash.escalation_hours` | P | 2 | SA | |
| `deals.surprise_box.enabled` | Ci | off | SA, CM | |
| `deals.surprise_box.max_discount_pct` | C | 60 | SA | |
| `featured.enabled` | Ci | on | SA | |
| `featured.slots_per_zone` | Z | 3 | SA, CM | |
| `featured.price_per_week` | Z | 50 PLN | SA, MKT | |

### 21.6 Payments, COD, wallet, promotions

| Key | Scope | Default | Who | Effect |
|---|---|---|---|---|
| `payments.methods` | C | PL: card, BLIK, transfer · DE/FR: card, Apple Pay, Google Pay, SEPA | SA | Checkout options. |
| `cod.enabled` | Ci | on | SA, CM | **Single master switch:** customer checkout, driver cash UI, routing cash constraint, finance cash reconciliation (§8.6). |
| `cod.allowed_for.select` | Ci | on | SA, CM | |
| `cod.allowed_for.extras` | Ci | on | SA, CM | |
| `cod.allowed_for.subscriptions` | Ci | on | SA, CM | Turning it off moves COD subscriptions to "payment method required" (7-day grace). |
| `cod.max_amount_per_delivery` | Ci | 150 PLN | SA, CM | |
| `cod.strikes_to_block` | P | 2 | SA | |
| `cod.strike_window_days` | P | 60 | SA | |
| `cod.no_show_fee.enabled` | Ci | off | SA | |
| `driver.cash_limit` | Ci | 500 PLN | SA, CM | Alert at 80%. Routing stops assigning cash orders at 100%. |
| `wallet.enabled` | C | on | SA | Wallet UI, skip compensation, refund destination, loyalty redemption. |
| `wallet.topup.enabled` | C | on | SA | |
| `wallet.use_for_renewals` | C | on | SA | |
| `coupons.enabled` | C | on | SA, MKT | |
| `coupons.max_discount_pct` | C | 50 | SA | Ceiling for MKT. |
| `tips.enabled` | Ci | on | SA, CM | Customer tip UI, driver tips section. |
| `tips.options_pct` | Ci | [5,10,15] | SA, CM | |
| `tips.preselect` | Ci | none | SA | |
| `refunds.cs_limit` | C (per-agent override) | 150 PLN | SA | |
| `renewal.charge_hours_before` | P | 48 | SA | |
| `renewal.paylink_days_before` | P | 3 | SA | |

### 21.7 Tax and invoicing

| Key | Scope | Default | Who | Effect |
|---|---|---|---|---|
| `vat.rates` | C (effective-dated) | §8.8 table | SA (ACC view) | Every quote and document. |
| `invoicing.always_generate` | P | on 🔒 | — | |
| `invoicing.retention_years` | P | 7 🔒 | — | |
| `invoicing.consolidated_day` | P | 1st 06:00 | SA | |
| `einvoice.channel` | C | PL KSeF · DE XRechnung · FR Factur-X/PDF | SA | |
| `receipt.show_vendor_name` | C | on | SA | Visibility (§21.11). |

### 21.8 Vendors

| Key | Scope | Default | Who | Effect |
|---|---|---|---|---|
| `commission.pct` | C × vendor type (vendor override) | home 15 · restaurant 20 · cloud 18 · catering 18 | SA | Earnings, statements. 15 days' notice (P2B). |
| `cutoff.defaults_and_limits` | C × vendor type | §13.7 table | SA | Vendor cutoff picker. |
| `vendor.payout.schedule` | C | weekly Fri 17:00 | SA, ACC | |
| `vendor.payout.min_amount` | C | 50 PLN | SA, ACC | |
| `vendor.payout.on_request` | C | on | SA | |
| `vendor.evening_digest_time` | Ci × vendor type | home 19:00 · restaurant 20:00 · catering 18:00 · cloud 20:00 | SA, CM | Vendor forecast push and customer "tomorrow's menu" push. |
| `vendor.analytics.visible_metrics` | P | all except benchmarks | SA | |
| `vendor.review_response.enabled` | Ci | on | SA, CM | |
| `vendor.legal_statuses` | C | PL: business, KP, small seller · DE/FR: business, KP | SA | Registration options. |
| `small_seller.monthly_limit` | C | set yearly by law | SA | Tracker. |
| `small_seller.warning_pct` | C | 80 | SA | |
| `small_seller.registration_grace_days` | C | 30 (0 = registration required before go-live) | SA, CM | |
| `small_seller.kitchen_photos_required` | C | on | SA, CM | |
| `small_seller.statements.enabled` | C | on | SA | |

### 21.9 Drivers

| Key | Scope | Default | Who | Effect |
|---|---|---|---|---|
| `driver.pay_per_delivery` | Ci × vehicle | bicycle/e-bike 12 PLN · scooter/car 14 PLN | SA | Earnings, recruitment page ranges. |
| `driver.failed_delivery_pay_pct` | P | 50 | SA | |
| `driver.min_guarantee.enabled` | Ci | on | SA, CM | |
| `driver.min_guarantee.amount_per_shift` | Ci × shift | 60 PLN | SA, CM | |
| `driver.bonus.tiers` | Ci | [30 deliveries/week → 150 PLN] | SA, CM | |
| `driver.payout.schedule` | C | weekly Fri | SA, ACC | |
| `driver.instant_payout.enabled` | C | on | SA | |
| `driver.instant_payout.fee` | C | 0 | SA | |
| `driver.availability_confirmation.required` | Ci | on | SA, CM | |
| `driver.no_show_minutes` | P | 15 | SA | |
| `driver.shift_cancel_notice_hours` | P | 2 | SA | |
| `driver.document_types` | Ci | §14.1 table | SA, CM | Registration, profile, expiry jobs. |

### 21.10 Growth

| Key | Scope | Default | Who |
|---|---|---|---|
| `loyalty.earn.enabled` / `loyalty.redeem.enabled` | C | on / on | SA, MKT |
| `loyalty.points` | C | delivery 10 · rating 5 · streak 50 · referral 100 | MKT |
| `loyalty.redeem_rate` | C | 100 pts = 5 PLN | SA |
| `loyalty.expiry_months` | C | 12 | SA |
| `referral.enabled` | C | on | SA, MKT |
| `referral.referrer_reward` / `referral.referee_reward` | C | 15 / 20 PLN | MKT (within the SA budget) |
| `referral.max_rewards_per_month` | C | 10 | SA |
| `gift.enabled` | C | on | SA, MKT |
| `gift.durations` | C | 1w, 2w, 1m | MKT |
| `gift.expiry_days` | P | 90 | SA |
| `churn.skip_threshold` | P | 2 in 14 days | SA |
| `retention.offer` | C | 20% off next period, 1 per 90 days | MKT |
| `b2b.enabled` | C | on | SA |
| `b2b.discount_tiers` | C | 10+:10% · 20+:15% · 50+:20% | SA |
| `b2b.payment_terms_days` | C | 14 | SA, ACC |
| `campaigns.max_marketing_push_per_day` | P | 1 | SA |
| `analytics.ga4.enabled` / `analytics.ga4.measurement_id` | P | off / — | SA, WEB |

### 21.11 Visibility rules

| Key | Default | Locked? | Effect |
|---|---|---|---|
| `visibility.customer.final_price` | on | 🔒 EU | The final VAT-inclusive total is always shown. |
| `visibility.customer.delivery_fee_line` | on | 🔒 | The delivery fee is always a separate line. |
| `visibility.customer.vat_breakdown_checkout` | on | — | VAT summary at checkout (receipts always show VAT rates). |
| `visibility.customer.driver_rating` | on | — | Driver card in tracking. |
| `visibility.customer.vendor_review_count` | on | — | Listings. |
| `visibility.receipt.vendor_name` | on | — | "Prepared by" line. |
| `visibility.vendor.commission_rate` | on | 🔒 P2B | Vendor earnings. |
| `visibility.vendor.customer_alias_format` | first name + initial | — | Alternative: order code only. |
| `visibility.driver.customer_alias_format` | first name + initial | — | Alternative: order code only. |
| `visibility.vendor.benchmarks` | off | — | Vendor analytics. |

### 21.12 Platform

| Key | Scope | Default | Who |
|---|---|---|---|
| `languages.enabled` / `languages.default` | C | PL: pl, en · DE: de, en · FR: fr, en | SA |
| `notifications.type.{key}.enabled` | Ci | on (critical types 🔒) | SA, MKT |
| `sms.type.{key}.enabled` | C | OTP 🔒 · PIN on · failed delivery on · payment failure off | SA |
| `ratings.separate_categories` | P | on | SA |
| `ratings.window_hours` | P | 24 | SA |
| `ratings.thresholds` | P | driver 3.5/20 · vendor 3.8/50 | SA |
| `gdpr.deletion_sla_days` / `gdpr.escalation_day` | P | 30 🔒 / 25 | — |
| `gdpr.inactive_anonymise_years` | P | 3 | SA |
| `wrapper.min_version.{customer,vendor,driver}` | P | 1.0.0 | SA |
| `settings.rollback_days` | P | 30 | SA |
| `audit.retention_years` | P | 7 🔒 | — |

---

## 22. Scheduled jobs

**Rules for every job:**
- Idempotent: running it twice has no extra effect.
- Protected by a distributed lock so only one instance runs at a time.
- Logged with a run summary.
- Retried with backoff on failure.
- Times are evaluated in each city's time zone.

| Job | When | What |
|---|---|---|
| Materialise deliveries | Hourly | Creates or updates deliveries for the next `menu.preview_days` days (§9.4). |
| Lock at cutoff | Every minute | Locks deliveries whose `cutoffAt` has passed. Freezes content and price. Updates vendor counts. |
| Select acceptance timeout | Every minute | Expires unaccepted Select orders and refunds them. |
| Route planning | Per city × slot at planning time | §14.3. |
| No-show check | Every minute | Shift start + N min with the driver offline → no-show, re-plan. |
| Shift confirmation reminder / alert | Hourly | Sends reminders 24 h before; alerts on unconfirmed shifts 2 h before. |
| Shift reminder | Every 5 min | Sends the push 30 min before shift start. |
| Evening digest | Per vendor type time | Vendor forecast push and customer tomorrow's-menu push (only if the menu is confirmed). |
| Menu-pending reminder | Daily | Reminds vendors about dates within 48 h that are still unconfirmed. |
| Renewals | Every 15 min | Charges renewals due in 48 h; sends pay links due in 3 days. |
| Payment retries | Hourly | Runs the 24 / 48 / 72 h retry flow (§8.5). |
| Pending payment reconciliation | Every 15 min | Re-checks provider status of payments pending > 15 min. |
| Abandoned checkout cleanup | Hourly | Deletes `pending_payment` subscriptions older than 1 h. |
| Period rollover | Hourly | Moves subscriptions to their next period, ends `cancelling` subscriptions at period end, applies pending cycle changes. |
| Pause auto-resume, vacation auto-resume | Hourly | |
| Holiday import | 2 Jan + on demand | Creates pending holidays for confirmation. |
| Holiday notices | Daily | Sends notices 7 and 3 days before a holiday. |
| Slot deactivation grace | Daily | Moves remaining subscribers when the grace period ends. |
| Consolidated B2B invoices | 1st of month 06:00 | |
| Small-seller monthly statements + tracker | 1st of month 06:00 + daily tracker | |
| Annual small-seller summary | 10 Jan | |
| Vendor and driver payout drafts | Per schedule | Draft for ACC approval. |
| E-invoice transmission and status polling | Every 10 min | |
| Document expiry | Daily | Reminders by document type; auto-suspend on expiry. |
| Badge expiry | Daily | |
| Rating thresholds | Daily | |
| Bad debt flags | Daily | |
| Churn health scores | Daily | |
| COD strike window cleanup | Daily | |
| Credit limit and overdue (B2B) | Daily | |
| GDPR SLA escalation | Daily | |
| Inactive account anonymisation | Monthly | |
| Loyalty expiry, gift expiry refunds, promotion budget stop | Daily | |
| Wallet / cash / payout reconciliation checks | Nightly | Alerts ACC on any mismatch. |
| Low stock alerts | Every 15 min | |
| Delivery-fee distance cache warm-up | Nightly | |

---

## 23. Cross-panel synchronisation

### 23.1 Sync matrix (every feature, every touchpoint)

✓ = must be built in that panel. — = not applicable.

| Feature | Customer | Vendor | Driver | Office | Admin | Jobs / notifications |
|---|---|---|---|---|---|---|
| Zones and address validation | Onboarding, addresses, checkout | Zones served | Assigned zones | Office addresses | Zone editor, demand map | — |
| Dynamic slots | Schedule, calendar, Select | Slots offered, cutoffs | Shifts | Employee schedules | Slot and shift editor, deactivation | Grace job, notices |
| Cutoff | Calendar lock, countdowns | Cutoff settings, countdown | — | — | Limits per vendor type | Lock job |
| Subscription (all types) | Checkout, calendar, change, cancel | Orders, subscriber analytics | Stops | Bulk plans | Search, CS actions | Materialise, renew |
| Smart Rotation | Builder, calendar colours | Own-day orders only | Invisible | — | Counts, toggle | — |
| Family Box | Setup, sets | Labelled sets | "× N sets" stop | — | Counts | — |
| Extras | Home suggestions, calendar, recurring, Select | Extras menu, +Extra badge, forecast | Manifest | Policy toggle | Toggle, reports | Batched vendor push |
| COD | Checkout option, "Pay at door", strikes | Nothing changes (always paid) | Collect cash, cash card, limit | Not available | Toggle, cash reconciliation, bad debt | Strike, limit, disable flows |
| Wallet | Balance, top-up, credits | — | — | — | Adjustments, reconciliation | Nightly check |
| Payment failure | Banner, update method | — | — | — | Alerts, tickets | Retry job |
| Skip / pause | Calendar | Prep counts, skip push | Fewer stops | Policy | CS on behalf | Credit / extension |
| Vendor vacation / closure | Notices, extension | Vacation screen | — | Notice to affected employees | Force-end | Resume job |
| Holidays | Calendar icon, notices | Notice | "No shift" | Not billed | Import + confirm | Notice job |
| Special instructions | Input | Badge + acknowledge gate | — | — | CS view | — |
| Collection PIN | — | Show PIN, regenerate | Enter PIN | — | PIN-failure alerts | — |
| Delivery proof | Preference, PIN display | — | PIN / photo | — | Lock method, view proof | — |
| Live tracking | Map, ETA, arriving soon | Driver ETA | Background GPS | — | Live map | Arriving-soon trigger |
| Failed delivery | Notice, ticket | Box returned | Failure flow | Billing rule | Queue, resolution | Ticket, SMS |
| Ratings | Rate (3 categories) | Meal rating, respond | Delivery rating | — | Thresholds, moderation | Daily check |
| Tips | Tip screen | — | Tips earnings | — | Toggle, reports | — |
| Invoices | Receipts, company invoice | Statements | Payout statements | Consolidated invoices | Finance, e-invoice | Monthly jobs |
| Payouts | — | Earnings, payouts | Earnings, cash netting | — | Payout runs | Draft jobs |
| Select + deals | Select flow, deals | Accept/reject, deals | Stops | — | Approvals | Timeout job |
| Featured | Gold label | Purchase, stats | — | — | Prices / slots | — |
| Badges | Badges, filters | Apply, status | — | — | Review queue | Expiry job |
| Small seller | Invisible | Tracker, statements | — | — | Tracker alerts, upgrade notice | Monthly / annual jobs |
| Growth (loyalty, referral, gift, trial, churn) | Screens | — | — | — | Config, analytics | Jobs |
| Legal re-acceptance | Modal | Modal + gating | Modal + gating | Modal | Publish, dashboard | — |
| GDPR | Export, delete | — | — | — | Tickets, execute | SLA job |
| Notifications | Preferences | Preferences | Preferences | — | Per-type toggles, templates | Sender |
| Settings change | Live refresh | Live refresh + notice | Live refresh + notice | Live refresh | Registry, rollback | `config:updated` |

### 23.2 End-to-end flows (each must pass as an automated E2E test)

1. **New prepaid subscription (PL, card)**
   1. Visitor enters an address and the zone matches.
   2. Onboarding.
   3. Plans → picks Maria's Kitchen "Keto Lunch", Mon–Fri, Lunch, start next Tuesday, weekly, adds a recurring "Extra roti ×2" on Mon/Wed.
   4. The quote shows the period price with VAT lines.
   5. Accepts the Terms of Sale and pays with P24 card (tokenised).
   6. Webhook → subscription active → 10 days of deliveries materialised → customer push → vendor "New subscriber".
2. **Daily delivery**
   1. Cutoff (previous day 20:00) locks tomorrow's deliveries.
   2. At 19:00 the vendor received the digest.
   3. Next day, after the lunch slot's latest cutoff, route planning runs: the vendor sees driver Jan; Jan gets "Route ready".
   4. The vendor acknowledges a "no onions" note → starts preparing → marks the batch ready → PIN 7842 → Jan is notified.
   5. Jan enters 7842 → batch collected → vendor notified.
   6. Out for delivery: customer push with PIN; Arriving soon at 500 m.
   7. Jan enters the PIN → delivered → customer push → rating within 24 h → tip.
   8. A receipt is already issued for the period.
   9. Friday payout run: vendor statement and Jan's statement.
3. **COD subscription**
   1. The customer chooses Pay at door (eligible, verified phone, Kraków has COD on).
   2. Active immediately. The calendar shows "Pay at door 34.50 PLN".
   3. At delivery, Jan sees "Collect 34.50 PLN" → Cash collected → PIN → delivered.
   4. Jan's cash +34.50, and a receipt marked "cash" is issued.
   5. On the next delivery the customer is not home: failed (photo) → COD strike 1. A second strike within 60 days → auto COD block → the subscription goes to payment hold → the customer is asked to add a card.
   6. Jan reaches 400/500 PLN → warning. At 500, the router gives him no more COD stops.
   7. Friday: payout = earnings − cash. The Accountant records a deposit for the remainder.
4. **One-off extra**: §10.5 scenario, including the COD variant (the amount is added to the cash due) and the company employee variant (the employee pays personally).
5. **Skip / pause / swap**
   - Skip a prepaid delivery → wallet credit and the vendor count decreases.
   - Skip at the monthly limit → button disabled.
   - Pause 5 days → end date extended.
   - Swap a dish → the vendor sees the new dish.
   - All of these are refused after cutoff.
6. **Change flows**
   - Switch vendor mid-week → preview with credit → effective from the first unlocked date.
   - Upgrade weekly → monthly → effective at the next period.
   - Add Dinner slot with a different vendor → second subscription. A third slot is refused (`max_slots_per_day = 2`).
   - Address change to a zone the vendor doesn't serve → forced vendor switch.
7. **Payment failure**: the renewal card fails → silent retry at +24 h → at +48 h push + email + admin alert → at +72 h hold + CS ticket. Deliveries continue for 3 days. The customer updates the card → immediate charge → active.
8. **Cancel**: 2 taps → shows end date and remaining deliveries → Keep my subscription reverses it → cancel again → ends at period end. COD variant ends after locked deliveries. Annual variant: pro-rata refund.
9. **Vendor vacation**: the vendor sets 15–22 Jul → subscribers notified → no deliveries → end dates extended. Rotation subscribers lose only that vendor's weekdays. Auto-resume, then "Kitchen is back".
10. **Holiday**: SA imports holidays → confirms 11 Nov → notices at 7 days and 3 days → calendar icon → deliveries cancelled by the platform → prepaid extended, company not billed, drivers see "No shift".
11. **Slot deactivation**: CM deactivates "Late Dinner" → affected subscribers prompted → 14-day grace → remaining ones moved to the fallback slot → notified.
12. **Select order**
    - Order a dish for tomorrow → vendor accepts within 15 min → delivered → "Subscribe?" push → one-tap checkout.
    - Rejection or timeout → automatic refund.
13. **Failed delivery resolution**: the driver fails with "customer not available" plus a photo → ticket → CS grants a credit (or not, per policy) → credit note if invoiced → notifications.
14. **Complaint**: the customer reports "Allergen issue" with a photo → ticket with 1 h SLA → CS refunds 40 PLN (within limit) → refund is charged back to the vendor → vendor notified.
15. **B2B**: the company applies → SA approves (tier 10%, credit limit 5,000 PLN) → the manager invites 12 employees → bulk plan → employees skip within policy → month end consolidated invoice with KSeF submission → overdue at 21 days → account paused → paid → resumed.
16. **Small-seller home cook (PL)**: registers as a small seller → uploads kitchen photos and food registration proof → CM approves → sells → tracker hits 80% → warning to the cook and CM → monthly statement on the 1st → annual summary in January.
17. **Gift**: buy a 2-week gift → the recipient redeems → configures → "Paid by gift" → the gift ends → offered their own subscription.
18. **Referral**: A shares a code → B subscribes with 20 PLN off → B's first delivery is delivered → A gets 15 PLN in the wallet. The same device blocks the reward.
19. **Legal re-acceptance**: WEB publishes a new Driver Agreement with re-acceptance → a driver opens the app → blocking modal → can't go online until accepted.
20. **GDPR deletion**: request → ticket → CS executes → PII is gone, orders show ANON_…, invoices are kept, the confirmation email is sent. No action by day 25 → escalation to SA.
21. **COD switched off for a city**: CM turns it off → COD hidden at checkout → COD subscribers prompted (7-day grace) → driver cash collection continues for remaining COD deliveries → reconciliation until cash is zero.
22. **Wrapper**: in mock-wrapped mode:
    - push permission and token registration
    - deep-link tap opens tracking
    - background GPS posts with the upload token
    - P24 payment through `browser.openSecure` returns correctly
    - camera photo proof
    - the minimum-version gate shows the update screen

---

## 24. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | API p95 < 300 ms for reads and < 800 ms for writes (excluding payment providers). Customer pages: Largest Contentful Paint < 2.5 s on a mid-range phone over 4G. Route planning for 500 deliveries per slot finishes in < 60 s. |
| Scale target (year 1) | 3 countries, 10 cities, 50,000 customers, 1,500 vendors, 1,000 drivers, 30,000 deliveries per day. |
| Availability | 99.9% monthly for API and web. Planned maintenance outside 22:00–06:00 is not allowed during slot windows. |
| Realtime | Driver location reaches the customer map in < 3 s. Status changes reach all panels in < 2 s. |
| Consistency | Every money operation runs in a DB transaction with idempotency keys. Webhooks are idempotent. No negative wallet balance is possible. |
| Backups | Daily DB snapshot plus point-in-time recovery (7 days). Object storage versioning. Restore is tested quarterly. |
| Security | OWASP ASVS L2 controls, dependency scanning, secret scanning, penetration test before launch. |
| Privacy | Data minimisation. PII masked in admin lists by default. Access to PII ("Reveal") is logged. |
| Accessibility | WCAG 2.1 AA (§4.7). |
| Browser support | Last 2 versions of Chrome, Safari, Firefox and Edge. iOS Safari 15+. Android WebView current. |
| Testing | Unit tests for the quote/VAT/cutoff/schedule engines (≥90% coverage on these modules). API integration tests. E2E tests for every flow in §23.2 (Playwright) in all three modes (browser / PWA / mock wrapper). Payment providers run in sandbox mode in CI. |
| Environments | Development, staging (provider sandboxes, seeded data) and production. Feature rollout uses the settings registry, not per-account environment switching. |
| Seed data | Staging seed: PL/Warsaw, DE/Berlin and FR/Paris, each with 3 zones, Lunch + Dinner slots, 6 vendors (one of each type, plus a small seller), 10 plans with 14 days of menus and extras, 6 drivers with shifts, 20 customers in mixed states (prepaid, COD, rotation, family, cancelling, payment hold), 1 B2B company with 5 employees, sample coupons, holidays and legal documents in all languages. |
| Documentation | OpenAPI spec, bridge contract (§5) as a versioned markdown/JSON schema, runbook for payouts / cash / holidays, the Security Architecture document. |

---

## 25. Build order (milestones)

Build in this order. Each milestone ends with its E2E flows (§23.2) passing.

| # | Milestone | Contents | E2E flows |
|---|---|---|---|
| M1 | Foundation | Monorepo, auth (all methods, roles, 2FA), settings registry + live config, i18n, audit log, object storage, notifications service (push / email / SMS, templates), countries / cities / zones, admin users, design system, mock bridge. | — |
| M2 | Catalog and vendor onboarding | Vendor registration (legal statuses, documents), admin review, plans / dishes / menu calendar / extras / capacity, cutoffs, delivery days, slots and shifts. | — |
| M3 | Customer core | Onboarding, address validation, Plans browse / filters / detail, `quote()` + VAT engine, checkout (P24 + Stripe + wallet + COD), subscriptions (single), materialisation, calendar actions, receipts / invoices. | 1, 5 |
| M4 | Operations | Driver registration and documents, shifts / confirmation / attendance, route planning, vendor prep board + collection PIN, driver route / pickup / delivery / proof / COD / failure, live tracking, admin live ops. | 2, 3, 13 |
| M5 | Money operations | Renewals, payment failure flow, refunds and credit notes, payouts (vendor / driver / Kitchen Partner), cash reconciliation, statements, e-invoicing, VAT report. | 7, 8 |
| M6 | Subscription depth | Change engine, Smart Rotation, Family Box, extras (all modes), vendor vacation / closures, holidays, slot deactivation, vendor suspension handling. | 4, 6, 9, 10, 11, 21 |
| M7 | Select and deals | Select flow + acceptance, flash deals, surprise boxes, featured listings. | 12 |
| M8 | B2B Office | Company onboarding, office panel, company-paid subscriptions, consolidated invoices, credit control. | 15 |
| M9 | Growth and quality | Loyalty, referral, gift, trial, coupons, AI recommendations, churn, segments / campaigns / banners, ratings and reviews + vendor responses, badges, small-seller tracker / statements, analytics and reports. | 16, 17, 18 |
| M10 | Compliance and hardening | Support inbox completeness, GDPR export / deletion, legal CMS + re-acceptance, cookie consent + GA4, accessibility audit, security review, load test, wrapper contract tests. | 14, 19, 20, 22 |

---

## Appendix A — Removed from the source PRDs, and why

| # | Removed | Source | Why |
|---|---|---|---|
| A1 | **Organic Pantry Box / Shop Partners** (5th vendor type, pantry gap shifts, pantry orders, teal UI, ACM-123–130, 8 notifications, return-stock tracking Gap P) | Master Amendment 1 PB-1…PB-8; Amendment v2 Gap P | The product owner excluded it. It is a separate grocery business with its own shifts, order windows, VAT rates and dashboards, and it doubles operational complexity. |
| A2 | **Fleet partner companies**: Fleet Partner Portal, Fleet Manager role, fleet invitations, fleet staff accounts, fleet invoices and e-invoice formats, fleet payouts, fleet commission per delivery, ACM-101–122 | Controls Matrix §5; Master Amendment #14–16; Part 3 | The product owner excluded it. Drivers are contracted and paid by the platform directly. Document management for drivers moved to the City Manager (§16.7). |
| A3 | **Preferred fleet partner per vendor** (Gap AD, ACM-169/170) | Addendum 2 | It depends on fleet partners (removed). It also adds routing exceptions with little benefit at launch. Can be revisited later as "preferred driver". |
| A4 | **Firebase Remote Config / OTA / CodePush**, OTA release channels, environment assignment per account, feature flags per environment (ACM-87, 92, 93, 94), "OTA update banner" | Part 1 §13; Controls Matrix | Native over-the-air tooling isn't needed: the product is a web app inside a wrapper. Live settings (§4.5) deliver changes in seconds. Normal dev/staging/prod deployments replace per-account environment switching. The only native-side control kept is the minimum wrapper version. |
| A5 | **App theme / accent colour per city; logo changes pushed to apps** (ACM-90/91) | Controls Matrix | Not needed. Branding is part of the design system and changes through a deploy. |
| A6 | **EU reverse-charge invoices for meals** | Part 1 §2 | Legally inapplicable. Meals and delivery are supplied and consumed locally, so local VAT always applies. VIES validation is kept only for B2B buyer identity. |
| A7 | **"Food VAT → vendor, delivery VAT → fleet partner" note on checkout and receipts** | Part 1 CA-07 | It would be inaccurate under the unified reseller model (§8.8), and fleet partners no longer exist. It confused customers without legal need. |
| A8 | **Invoice-type lock** (admin forces all customers to receipt or company invoice) | Part 1 §13 | Not needed. Customers choose. Legal requirements are met in both cases. |
| A9 | **Peak-hours demand heatmap and "go to the hottest zone"** (DA-08) | Part 3 §9 | Contradicts the model. Drivers follow centrally planned routes for scheduled slots; they don't hunt for on-demand orders. |
| A10 | **Separate "seasonal campaigns" engine** (ACM-98) | Controls Matrix | Duplicates coupons + banners + campaigns, which already support date ranges, vendor scope and targeting (§16.12). |
| A11 | **Pre-order for new meal launches** (Gap M) | Amendment v2 | Covered by the 10-day menu preview, "Menu coming soon" notifications, and Select orders up to 7 days ahead. A separate reserve-now-pay-later flow would add a payment state nothing else uses. |
| A12 | **Manual "prepared count" stock counter** (Gap E) | Amendment v2 | Orders are known before cutoff, so manual counting adds no information. Replaced by automatic capacity / stock per dish / plan / extra (§13.6). |
| A13 | **WhatsApp Business invoice delivery** (Gap J, ACM-156) | Amendment v2 | Extra paid integration and template approvals for little value. Invoices are emailed and downloadable, and links can be shared through the native share sheet. |
| A14 | **Mailchimp sync** (Gap I, ACM-155) | Amendment v2 | The built-in segments + email/push campaigns (§17.7) cover it without exporting customer PII to a third party. |
| A15 | **Google Drive / Firebase Storage for documents** | Parts 2–3, Amendment v2 | Replaced by private S3-compatible storage with signed URLs. This is a single storage system and gives better GDPR control. |
| A16 | **"Certified Kitchen Partner" badge on customer listings** | Part 1 CA-11 | Customers don't need the vendor's legal structure. Customer documents always come from the platform. |
| A17 | **"Cancel — minimum commitment" setting** (ACM-15) | Controls Matrix | Redundant with "cancel takes effect at the end of the paid period". |
| A18 | **Fortnightly = deliveries every other week** | Gap L | Replaced by "billed every 14 days, same weekly delivery days". Alternate-week deliveries confused the calendar and the vendor forecasts. |
| A19 | **Separate driver COD switch** (ACM-79) | Controls Matrix | Merged into the single `cod.enabled` city switch. Two switches allowed the incoherent state "customer can choose COD but drivers can't collect" (§8.6). |
| A20 | **Separate shift-hours setting** (ACM-76) | Controls Matrix | Shifts are generated from and linked 1:1 to slots (§7.2), so the times can't drift apart. |
| A21 | **Vendor-level delivery fee overrides** (3-level hierarchy) | Controls Matrix ACM-21 | Vendors don't set delivery prices; the platform does. Kept: city default → zone override → subscription discount. |
| A22 | **Tip VAT declared by fleet partner** | Part 3 | Fleet partners were removed. Tips are a pass-through to the driver, with tax treatment configurable per country (§8.8). |
| A23 | **Track-1 sales before food registration (30-day grace with no document)** | Gap AA / ACM-163 | Selling food before registration conflicts with EU food-hygiene law. Kept: go live with proof of application, with the final document due within the grace period, where the country allows it (§13.2.2). |
| A24 | **Kitchen Partner → cook payout split computed by the platform** | Part 1 §3, Part 2 §7 | Kept out of scope. The platform pays the Kitchen Partner, and the partner pays its cooks under their own contract. This avoids the platform running payroll for a third party. |

## Appendix B — Conflicts and duplicates merged into one rule

| # | Conflict in the source PRDs | Unified rule |
|---|---|---|
| B1 | Hard-coded Breakfast/Lunch/Dinner (Part 1, ACM-10–12) vs fully dynamic slots (Gap A) | Dynamic slots only, each linked 1:1 to a shift (§7.2). |
| B2 | Three cutoff sources: slot cutoff (Gap A), vendor-type defaults (ACM-55–57), vendor setting (VM-14) | Vendor picks within the admin limits for its type, never later than the slot's latest cutoff (§13.7). |
| B3 | "Start date always next Monday" vs custom days, trials and rotations | The customer picks any start date with an open cutoff, up to 14 days ahead. Periods are anchored to that date (§9.2). |
| B4 | Pause max 2 days (ACM-14) vs churn recovery action "Pause 3 days" | Default max pause is 7 days. Recovery uses the configured max (§9.5, §17.6). |
| B5 | Max slots per day default 1 (ACM-148) vs the "add Dinner to existing Lunch" flow (Gap S) | Default 2 (§9.2). |
| B6 | Upgrades "next billing cycle", vendor switch "next Monday", rotation edits "next cycle" — three different timings | One rule: content changes apply from the first unlocked delivery, with the money difference settled now. Billing-cycle changes apply at the next period (§9.6). |
| B7 | COD switch for customers (ACM-16) + COD switch for drivers (ACM-79) | One city switch plus scope toggles (§8.6). |
| B8 | Capacity cap (ACM-58) + live stock tracking (Gap E) + sold-out | One capacity/stock system (§13.6). |
| B9 | Driver attendance (Gap B) and availability confirmation (Gap Z): same feature described twice | One shifts/attendance spec (§14.2). |
| B10 | Eco packaging badge (Gap AI) and medical specialism badge (Gap AH): two separate badge systems | One Badges & Certifications module (§16.6). |
| B11 | Flash deals, surprise boxes, seasonal campaigns, coupons, trials, referrals: overlapping discounts with no stacking rules | One promotions model with explicit stacking rules (§8.10). |
| B12 | Vendor-type notification time (ACM-30) used both for the customer "tomorrow menu" push and the vendor forecast push | One `vendor.evening_digest_time` per vendor type drives both (§21.8). |
| B13 | Rating: single rating (Part 1) vs three categories (Gap R) vs thresholds (Amendment #18) | Three categories by default (single when switched off), with one threshold job (§18). |
| B14 | One-time orders (ACM-9 with time windows) vs Select mode (Gap AG) | One Select flow (§11.1). Acceptance windows come from vendor cutoffs and the accept timeout. |
| B15 | Delivery PIN "single attempt" vs a customer present at the door | 3 attempts, then photo proof plus a review flag (§14.7). |
| B16 | Driver tickets only (Part 3) vs customer "Talk to us live chat" vs CS complaint inbox | One support/ticket system for every panel (§19.1). |
| B17 | Invoice issuer "always the platform" vs "food VAT owned by vendor" | Reseller model: the platform is the seller to the customer. Vendors sell to the platform through self-billing (§8.8–8.9). *Needs tax-adviser sign-off per country.* |
| B18 | Wallet credit on skip vs holidays extending the end date | Configurable `skip.compensation` (wallet or extend). Holidays, vendor vacations and pauses always extend (§9.5, §7.3). |
| B19 | Polish-only holiday import and home-cook regime vs multi-country launch | Holiday import and small-seller regime are country settings (§4.2, §13.2.2). |
| B20 | Admin per-type notification toggles vs customer preferences vs force-notify | Three layers with clear precedence: critical types are always sent; admin type toggle → user preference; force-notify for SA operational broadcasts only (§20.1). |

## Appendix C — Added because the flow needed them (not in the source PRDs)

| # | Added | Why it's needed |
|---|---|---|
| C1 | **Full add-on (extras) system** (§10): vendor extras, one-off per delivery, recurring, Select, payments for each payment mode, refunds, capacity, manifest | The source PRDs only had a "+Extra" badge and "add-ons section" with no flow behind them. |
| C2 | **COD for subscriptions as pay-per-delivery**, with eligibility, strikes, auto-block, driver cash limit in routing, cash netting/deposits and the city-off migration (§8.6) | Product-owner decision. Every panel had to be consistent with it. |
| C3 | **Flutter bridge contract** (§5), including background GPS posting natively and payments in a secure browser | The product owner wants Flutter wrappers. WebViews can't do background GPS or reliable 3DS/BLIK/Apple Pay alone. |
| C4 | **Multi-country configuration** (country entity, per-country seller entity, providers, VAT, languages, e-invoicing incl. KSeF/XRechnung/Factur-X, small-seller regime) | Product-owner decision: all three countries at launch. Polish B2B e-invoicing (KSeF) is mandatory in 2026. |
| C5 | **Renewal rules for non-tokenisable methods** (BLIK / transfer pay-links) | BLIK can't be charged off-session. Without this, renewals would silently fail. |
| C6 | **Generic change-preview engine** with money settlement (§9.6) | The source listed change types but no unified money and timing logic. |
| C7 | **Vendor suspension / deactivation / plan archive / zone drop effects on subscribers** (§9.8) | The source didn't define what happens to paying subscribers when a vendor disappears. |
| C8 | **Select acceptance timeout with auto-refund** | Vendors could otherwise leave paid orders hanging. |
| C9 | **Discount stacking rules + Omnibus 30-day lowest price** (§8.10) | Overlapping promotions were undefined. EU law requires showing the prior lowest price on announced reductions. |
| C10 | **Price-change notice to subscribers** (§8.1) | Charging a changed price on auto-renewal without notice is unfair under EU consumer law. |
| C11 | **Customer debt handling** (unpaid grace-period deliveries, COD no-show fee option) blocking new purchases | The payment-failure grace window and COD create receivables that need a defined outcome. |
| C12 | **B2B credit limit, overdue suspension and bank-statement matching** (§15.4, §16.9) | Postpaid company billing needs credit control. |
| C13 | **Vendor staff accounts** and **admin mandatory 2FA** | Kitchens have several people. Admin access to PII and payouts requires strong authentication. |
| C14 | **Missing-box handling at pickup** and **vendor charge-back for confirmed vendor-fault complaints** (with dispute) | Closes the money loop for operational errors. |
| C15 | **Unified support/ticket system with SLAs for every panel** (§19.1) | The source had only partial pieces (driver tickets, complaints, GDPR tasks). |
| C16 | **Wallet per country, nightly reconciliation; integer money; idempotent webhooks** | Required for correct money handling in multi-country. |
| C17 | **City launch checklist** (§4.2) incl. translation completeness | Prevents activating a city that can't take orders or would send English pushes. |
| C18 | **P2B transparency** (commission visible, 15-day notice for commission changes, ranking explanation, featured labelled as paid) | Required by EU Regulation 2019/1150 for platforms serving business users. |
| C19 | **Accessibility (WCAG 2.1 AA)** | European Accessibility Act (in force June 2025) covers consumer e-commerce. |
| C20 | **Data export (GDPR Art. 15/20)** next to deletion | The source only covered deletion. |
| C21 | **Gift redemption value rules and unredeemed refund** | The source didn't define what happens when the plan price differs from the gift value, or when the code expires. |
| C22 | **Annual plan cancellation refund rule** | "No refund until the end of the period" is unreasonable for 12-month prepayments under consumer law. |
| C23 | **Vendor delivery-day removal with subscriber notice** | Prevents vendors silently dropping days that subscribers pay for. |

## Appendix D — Items to confirm with the business before launch

1. **Tax model** (§8.8, B17): confirm the reseller/commissionaire model and the default VAT table with a tax adviser in PL, DE and FR.
2. **Small-seller rules:** confirm the yearly monthly limit (PL) and whether DE/FR allow any comparable regime (default: off).
3. **Food registration "proof of application" go-live** per country (§13.2.2): confirm with local food authorities. Set the grace period to 0 where it isn't allowed.
4. **Driver contracting model** per country (sole trader vs other forms) and the self-billing wording on payout statements.
5. **Cash deposit logistics** (hub locations, opening hours, bank transfer reference format) per city.
6. **Default money values in EUR** for DE/FR (delivery fees, driver pay, cash limit, rewards).
7. **Medical specialism wording:** legal review of health claims and the disclaimer (§16.6).

---
*End of document.*
