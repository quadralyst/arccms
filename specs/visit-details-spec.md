# Visit Details for Sign-ups and Form Leads: Build Spec (VD)

**Status:** BUILT on `feat/visit-details` (not merged, not deployed). Written 2026-12-16.
**Branch:** `feat/visit-details`, cut from `dev` (f7355b0f), in the worktree `../arccms-visit-details`.
**Shape:** one task, one phase (VD1).

When someone joins a signup form, Arc CMS records details of their visit: where they came
from, their device, how long they spent, and so on. When someone creates an account, it
records almost nothing. This task gives both one shared system, called **visit details**:
one field list, one collector in the browser, one server check, one place to store it per
person, and one admin panel to show it. It also fixes the gaps found while reviewing the
form side, the main one being that location has never been collected.

---

## 1. What exists today

### 1.1 Form leads

- **Collector on published pages:** `public/assets/js/arc-site.js` (section "Signup metadata").
  It sends about 45 fields as `signupMetadata` with `joinForm`.
- **Collector in the app:** `src/app/pages/waitlist/signup-metadata.service.ts`
  (`SignupMetadataService`). **Nothing uses it** outside its own spec. The in-app form
  (`src/app/pages/waitlist/waitlist.component.ts`, `/waitlist/{form-slug}`) sends no
  metadata at all, although `docs/website/forms.html` says it follows the same rule.
- **Server:** `functions/src/waitlists/joinForm.ts` stores `trimSignupMetadata(...)` from
  `functions/src/waitlists/formInput.ts` (60 keys, 500 characters a value, 20 query
  parameters) on `Waitlists/{form}/users/{member}.signupMetadata`, and always writes
  `ipAddress: ''`.
- **Consent:** collected only when analytics consent allows it (accepted the site usage
  banner, or the site shows none). Otherwise only the `utm_*` tags and the throwaway-address
  flag are sent.
- **Admin:** the member panel
  (`src/app/pages/admin/(waitlists)/joined-users/view-user-detail/view-user-detail.component.ts`,
  `metadataEntries`) and the form dashboard (source, device, visits, time on page).

Fields today (`src/app/pages/waitlist/signup-metadata.model.ts`):

| Group | Fields |
|---|---|
| Source | `utmSource`, `utmMedium`, `utmCampaign`, `utmContent`, `utmTerm`, `referrerUrl`, `landingPage` (in fact the page signed up on), `queryParams` |
| Device | `deviceType`, `operatingSystem`, `browser`, `browserVersion`, `screenResolution`, `language`, `connectionType`, `downlinkSpeed`, `prefersDarkMode`, `viewportSize`, `isTouchDevice`, `pageLoadTimeMs` |
| Time | `timezoneOffset`, `signupHour`, `signupDayOfWeek` |
| Visit | `timeOnPageMs`, `scrollDepthPercent`, `isReturnVisitor`, `visitCount`, `pageLoadTimestamp`, `firstVisitTimestamp`, `lastVisitTimestamp`, `totalTimeOnPageMs`, `maxScrollDepthPercent`, `formStartCount`, `clickCount`, `tabSwitchCount` |
| Location | `country`, `region`, `city`, `timezone`, `ipAddress` (never filled, see 1.3) |
| Quality | `isDisposableEmail` |

### 1.2 Sign-ups

Self sign-up creates the `users` record in four callables:

| Way | Callable | File |
|---|---|---|
| Email and password | `createAccountRecord` | `functions/src/auth/emailAccount.ts` |
| Email and PIN | `completeEmailSignup` | `functions/src/auth/emailPin.ts` |
| Phone and PIN | `completePhoneSignup` | `functions/src/auth/phoneAuth.ts` |
| Google | `ensureGoogleAccount` | `functions/src/auth/googleAccount.ts` |

The browser calls them from `src/app/pages/(auth)/sign-in.service.ts`. The record holds the
way (`by`), `createdAt` and the terms accepted. No source, device, visit, time zone or
location. The member's time zone is kept only on the device (`arc-member-zone`). App
accounts (`functions/src/app-kit/accounts.ts`) are made by the app, not by a visitor, and
are out of scope.

### 1.3 Problems found

1. **Location is never collected.** The keyless lookup (`https://ipapi.co/json/`) is only in
   the unused `SignupMetadataService.fetchGeoData`. The Geolocation switch under Settings,
   Integrations does nothing. Setup turns it on (`onboarding-setup.service.ts`), while
   `docs/features/setup-panel.html` says it is off unless turned on.
2. **Visitors cannot read the switch.** It lives in `Settings/integrations`, which is admin
   read only because it holds secrets. A published page or a signed-out visitor can never
   know whether to look up the location.
3. **Time is counted only on pages with a form.** `arc-site.js` starts tracking only when
   the page has `form[data-waitlist-form]`. "Total time" is time on form pages.
4. **The source is lost between pages.** `utm_*`, the referrer and the landing page are read
   from the page the person signs up on. A visitor who lands on `/?utm_source=x` and signs
   up on another page loses the campaign. This is the normal case for account sign-up.
5. **Time is saved on `beforeunload`**, which phones often skip, so time is undercounted.
6. **Only an offset, no zone.** `timezoneOffset` (minutes) is kept. The zone name
   (`Asia/Kolkata`) is only ever taken from the location lookup.

---

## 2. Decision log

| # | Decision | Choice |
|---|----------|--------|
| VD-D1 | One system | **One field list and one server check** for form joins and sign-ups: `src/shared/utils/visit-details.ts` is the source of truth, mirrored in `functions/src/shared/visit-details.ts` with a parity spec (the arrangement `geo.ts` already uses). `trimSignupMetadata` moves there as `trimVisitDetails`; `formInput.ts` re-exports it so callers do not change in this task beyond the import. |
| VD-D2 | Field names | **Existing names are kept**, so old form records, the dashboard and exports read as before. New fields are added (VD-D7). `ISignupMetadata` becomes `VisitDetails`; `ISignupMetadata` stays as an alias. |
| VD-D3 | Consent | **Unchanged rule**, now for sign-ups too: visit details only when analytics consent allows it. Without consent: the `utm_*` tags of this page, `isDisposableEmail` (forms), `deviceTimeZone`, `signupMethod` and `detailsAllowed: false`. Nothing is tracked or kept in the browser. **Location is the one exception, decided per site** (VD-D19). |
| VD-D4 | Location source | **In the browser, keyless**, as the switch was designed: `https://ipapi.co/json/` by default, `https://ipinfo.io/json` as the other choice. Not from a Cloud Function, because without a key the free allowance is counted per calling IP, and every function call comes from Google's shared addresses. Both hosts are already in the CSP `connect-src` (`firebase.json`). |
| VD-D5 | Location setting | **Moves to Settings, Cookie notice** (the site usage page), stored as `Settings/site-usage.location` (`{ on: boolean, provider: 'ipapi' \| 'ipinfo', withoutConsent: boolean }`), which visitors can read. The Geolocation card under Integrations is removed, with its key and custom endpoint, which never worked: a key in a browser call is public anyway. One switch, one choice, one tick box, short copy. |
| VD-D6 | Location default | **On for new installs** (setup writes `site-usage.location.on: true`, as setup does today for the old switch), and only for visitors whose consent allows it. Existing installs: while `location` is missing, published pages and the app treat it as off; the first time an admin opens the admin area, the value from `Settings/integrations.geo.geoEnabled` (missing: on) is copied into `site-usage.location`, one write, only while the field is missing. |
| VD-D7 | New fields | `deviceTimeZone` (IANA name from the device, through `canonicalZone(deviceZone())`); `firstSource`, `firstMedium`, `firstCampaign`, `firstReferrerUrl`, `firstLandingPage` (the first visit, saved on arrival); `entryPage` (the first page of this visit); `pagesViewed` (every page across all visits); `daysToSignup` (whole days from first visit); `signupMethod` (`form`, `email`, `email-pin`, `phone`, `google`, set by the server); `detailsAllowed` (whether consent allowed visit details, so the admin panel can say why fields are missing). |
| VD-D8 | Field meanings | `utm*`, `referrerUrl` and `landingPage` stay "this visit, the page signed up on". `totalTimeOnPageMs` now counts every page of the site, visible time only, and is labelled **Time on site**. `timezone` is now the device's zone when the lookup gives none; `timezoneOffset` stays. |
| VD-D9 | IP address | **Not stored.** The lookup's `ip` is dropped in the browser. `joinForm` keeps writing `ipAddress: ''` on new members, as now. |
| VD-D10 | Lookup timing | With consent: once per visitor, cached in `arc_session_data.location` (`{ country, region, city, timezone, at }`) and repeated after 7 days, run when tracking starts, never at submit, so a sign-up never waits for it. Without consent and `withoutConsent` on (VD-D19): only when the visitor starts a form (first focus in it) or opens the sign-up page, kept in memory only, never stored in the browser. 5 second timeout; a failure means no location, never an error. |
| VD-D11 | Tracking scope | **Every page**, published (`arc-site.js`) and app (the root component), not only pages with a form, when consent allows it. Both use the one browser store, `arc_session_data` in `localStorage`; the site and the app share an origin. Admin pages (`/admin/...`) are not counted. |
| VD-D12 | Time saving | On `visibilitychange` to hidden and on `pagehide`, not `beforeunload`. Only visible time counts. |
| VD-D13 | Where a user's details live | **`users/{docId}/visit_details/signup`**, one document, written once by the server at sign-up: the trimmed browser details plus `signupMethod` and `at` (server time). Not on the record itself, so the Users list stays light and the owner cannot edit it. `onUserDelete` already deletes everything under the record (`recursiveDelete`). |
| VD-D14 | Rules | `match /users/{userId}/visit_details/{docId} { allow read: if isAdmin(); allow write: if false; }`. The owner does not read it. |
| VD-D15 | Sign-up never fails on it | The callables take an optional `visit` field. It is trimmed, never refused. A failed visit details write is logged with `logger.warn` and the sign-up goes on. The record write and the details write are separate. |
| VD-D16 | In-app form | `waitlist.component.ts` sends the collector's details with `joinWaitlist`, as published forms do, so `/waitlist/{form-slug}` matches the docs. |
| VD-D17 | Admin panel | One component, `arc-visit-details` (`src/app/core/visit/visit-details.component.ts`), takes a `VisitDetails` and shows four groups: **Source** (first visit, this visit), **Place and time** (country, region, city, time zone, signed up at), **Visit** (visits, pages, time on site, days to sign up, scroll, clicks), **Device**. Empty groups are left out. With `detailsAllowed: false` it shows one line: "The visitor did not allow visit details." Used by the form member panel (replacing `metadataEntries`) and the admin user view (`src/app/pages/admin/users/(view-user)`), which reads the details document. Labels move from `admin.forms.detail.meta.*` to `admin.visit_details.*` in every language file. |
| VD-D19 | Location without consent | **Each site decides**, as its client wants: the tick box "Also for visitors who have not allowed visit details" under the location switch (`location.withoutConsent`), off by default. On: a visitor without consent still gets `country`, `region`, `city` and `timezone`, and nothing else of the visit (VD-D3, VD-D10). The help line says the site's privacy notice should then mention it. |
| VD-D18 | Removed | `SignupMetadataService` (unused) and its spec, replaced by the core tracker. The Integrations geolocation card, its form and its translation keys. |

---

## 3. Phase VD1: visit details for forms and sign-ups

Order of work inside the phase. The last item is the critical review.

### 3.1 Shared field list and check

- `src/shared/utils/visit-details.ts`: the `VisitDetails` type, the field list grouped as in
  VD-D17, `trimVisitDetails` (the caps of `trimSignupMetadata`, unchanged), and
  `NO_CONSENT_FIELDS`, the fields sent without consent (VD-D3).
- `functions/src/shared/visit-details.ts`: the mirror, with a parity spec running the same
  inputs through both.
- `formInput.ts` re-exports `trimVisitDetails` as `trimSignupMetadata`.

### 3.2 Browser collector (app)

- `src/app/core/visit/visit-tracker.ts` (`VisitTracker`, provided in root), started once
  from the root component in the browser, never on the server. It uses the consent check
  from `SignupMetadataService.trackingAllowed()`, moved here unchanged.
- It counts pages on router `NavigationEnd` (admin routes skipped), visible time (VD-D12),
  scroll depth, clicks and tab switches; saves the first visit fields on arrival
  (VD-D7); looks up the location (VD-D10) when `site-usage.location.on` is true.
- `collect(email?)` returns `VisitDetails`, or the consent-less subset.
- It keeps the `arc_session_data` shape of today and adds `pagesViewed`, `firstTouch` and
  `location`. Old stored data still loads (the legacy-key migration is kept).

### 3.3 Browser collector (published pages)

- `arc-site.js`: start tracking on every page when consent allows (not only with a form),
  add the same new fields, the same location lookup and cache, and the VD-D12 saving.
  It stays plain JavaScript. Its form submit sends the same shape as `VisitTracker.collect`.

### 3.4 Location setting

- Settings, Cookie notice: a switch "Look up the visitor's country and city", the provider
  choice and the tick box "Also for visitors who have not allowed visit details" (VD-D19),
  saved to `Settings/site-usage.location`. One line of help: it uses the visitor's
  IP address with a free service, only when they allow visit details, and the address
  itself is not kept.
- Remove the Integrations geolocation card (VD-D18). `saveAppKeys` and the other cards are
  unchanged.
- Setup writes `location: { on: true, provider: 'ipapi' }`. The one-time copy for existing
  installs runs on the admin shell's first load (VD-D6).

### 3.5 Forms

- `waitlist.component.ts` sends `VisitTracker.collect(email)` with the join (VD-D16).
- `joinForm` stores `trimVisitDetails(...)` with `signupMethod: 'form'` added by the server.

### 3.6 Sign-ups

- `sign-in.service.ts` sends `visit: tracker.collect()` with `createAccountRecord` (on the
  call that creates the record), `completeEmailSignup`, `completePhoneSignup` and
  `ensureGoogleAccount`.
- `functions/src/auth/visit-details.ts`: `recordSignupVisit(userDocId, raw, method)`
  writes `users/{docId}/visit_details/signup` (VD-D13, VD-D15). Each of the four callables
  calls it only when it created the record, never on a later sign-in.
- Rules: VD-D14.

### 3.7 Admin

- `arc-visit-details` component (VD-D17), used by the form member panel and the admin user
  view. The admin user view reads `users/{docId}/visit_details/signup` once when opened.
- The form dashboard keeps its numbers; "Avg. time on page" reads `totalTimeOnPageMs` and
  is labelled "Avg. time on site" when the value exists, `timeOnPageMs` otherwise.

### 3.8 Tests

- Parity spec for the two `visit-details.ts` copies; `trimVisitDetails` caps and dropping.
- `VisitTracker`: no tracking and no storage without consent; pages counted on navigation,
  admin routes skipped; visible time only; first visit fields kept across visits;
  location looked up once and again after 7 days, `ip` dropped, failure gives no location;
  `collect()` subset without consent; without consent and `withoutConsent` on, location
  only after the first form focus or on the sign-up page, and nothing written to storage.
- `arc-site.js`: tracking on a page with no form; the field names it sends match the
  shared list (the test loads it in the test DOM as `live-parts.spec.ts` does).
- Callables: each of the four writes the details document on a new account only, with
  `signupMethod` and server `at`; a bad or huge `visit` is trimmed; a failed details write
  does not fail the sign-up. `joinForm` adds `signupMethod: 'form'`.
- Rules tests: admin reads `visit_details`; the owner, another member and a visitor
  cannot read; nobody writes from a browser.
- `onUserDelete`: the details document is gone after the account is deleted.
- Component tests: groups, empty groups left out, the no-consent line, the user view
  reading the document.
- Settings: the site usage switch saves `location`; the Integrations page has no geo card;
  the one-time copy writes only while `location` is missing.

### 3.9 Docs

Update, then run `npm run docs:affected` for anything else it lists:

- `docs/features/forms.html` and `docs/website/forms.html`: the fields, location, time on site, the in-app form.
- `docs/features/sign-in.html` and `docs/features/users-and-roles.html`: visit details on sign-up and in the user view.
- `docs/reference/data-model.html`: `users/{docId}/visit_details`, its rule, `Settings/site-usage.location`.
- `docs/app/account-contract.html`: the details are per-person data, deleted with the account.
- `docs/features/analytics.html` and the site usage page: what consent covers, the location switch.
- `docs/features/setup-panel.html`: the geolocation sentence.
- `docs/reference/cloud-functions.html`: the optional `visit` field on the four callables.

### 3.10 Gate

`npm run gate` (docs checks, type check, whole suite, rules tests with Java 21) in the
background, run alone. All green before merging into `dev`.

### 3.11 Critical review (last task of the phase)

Review the whole phase: correctness, security (rules, what a browser can send, nothing
secret in public settings), consent (nothing tracked or stored without it, checked in the
browser pane with the banner on and off), data integrity (old form records still show),
UX on every touched screen (Cookie notice, Integrations, form member panel, admin user view,
sign-up by each way, published form, `/waitlist/{form-slug}`), tests, docs, and drift from
this spec. Fix every critical, high and medium item, re-run the gate, and report what was
fixed and the low items left, each with a recommendation.

---

## 4. Deploy

Run from the main checkout after the merge into `dev`, never from the worktree. Every
command starts with `npm run deploy`:

1. Functions: `joinForm`, `createAccountRecord`, `completeEmailSignup`,
   `completePhoneSignup`, `ensureGoogleAccount`.
2. Rules.
3. Website.

Until the functions are deployed, the new browser sends `visit` and the old functions
ignore it, so the order is safe.

---

## 5. Not in this task

- Copying a summary (first source, country) onto the audience Contact for segments.
- Visit details for app accounts made by an app.
- Exact location through the browser's permission prompt: it adds a prompt for little gain.
- `ensureGoogleAccount` writing its record without `newUserRecord`, so its fields can drift
  from the other ways. A small separate fix.
- Filling in details for people who signed up before this task: there is no data to use.

---

## 6. Phase VD2: a configurable scope (built 2026-12-17)

Some apps keep sign-up details only to debug and help people, never to track them or for
ads (BrikAve first). VD2 adds a scope, with today's behaviour as the default.

| # | Decision | Choice |
|---|----------|--------|
| VD-D20 | Setting | `Settings/site-usage.visitScope`: missing or `'consent'` is VD1 exactly; `'support'` tracks nothing and keeps nothing in the browser (a history kept before is deleted), and at a sign-up or form join sends, for everyone, only the support groups. `visitGroups` (missing: all) picks the groups: `device`, `connection`, `time`, `place`, `app` (`SUPPORT_GROUPS` in the shared field list). |
| VD-D21 | Place precision | `Settings/site-usage.location.precision`: `'country'`, `'region'` or `'city'` (missing: city), in either scope. Off stays `location.on: false`. |
| VD-D22 | Server check | The four sign-up callables and `joinForm` read the scope and keep only the fields it allows (`scopeVisitDetails`), whatever the browser sent, and mark a support record `visitScope: 'support'`. If the setting cannot be read: support, every group. |
| VD-D23 | App build | `appBuild`, from `APP_VERSION` (`text (commit)`), sent by the app in both scopes; published pages have no build to send. |
| VD-D24 | App lock | `src/custom/visit-details.ts` (`CUSTOM_VISIT_DETAILS`, shipped `{}`): each key set is fixed. Checked at build start, followed by the app at once, shown as fixed on the Cookie notice page, written to Settings by the admin shell after the one-time place copy, only when it differs. |
| VD-D25 | Place in support | Looked up for everyone once the sign-up page opens or a form starts (memory only), when the place group and the lookup are on; also once the settings arrive after the page opened. |
