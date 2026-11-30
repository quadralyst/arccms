# Usernames, Terms Version, Task Timetables and Dark Mode: Build Spec (UT)

**Status:** BUILT 2026-11-30, gate green (docs 62, suite 12352, rules 165); functions deployed to the dev install (xlm) and browser-checked. Not committed.
**Branch:** `feat/usernames-terms-dark`, cut from `dev` (b209f2c7).

Four generic features an app can turn on, asked for by an app built on Arc CMS and kept
generic here. Each is off, or changes nothing, until an app or admin chooses it.

1. **Usernames** (U): sign in with an email or a username; a username at sign-up.
2. **Terms version** (T): record which terms each member accepted, and ask members to
   accept new terms with a short "What has changed" message.
3. **Task timetables** (S): a stored next run for every scheduled task, a weekly
   timetable, and the site's time zone for daily and weekly tasks.
4. **Dark mode** (D): light, dark or same as the device, for the whole app.

---

## 1. Decision log

| # | Decision | Choice |
|---|----------|--------|
| U-D1 | Where the switch lives | **Code only**, `usernames: 'off' \| 'optional' \| 'required'` in `CUSTOM_SIGN_IN` (`src/custom/sign-in.ts`), with `reservedUsernames` the app adds to Arc's list. Read at build time, copied to `functions/src/sign-in.gen.ts`. No admin setting. The starter file is not edited. |
| U-D2 | Off | The default. No field, no step, the callables refuse with `usernames-off`. |
| U-D3 | Optional | Field shown at sign-up, may stay empty; can be added on the profile; the first field takes a username. |
| U-D4 | Required | Needed at sign-up. A signed-in person with none (a new Google account, an existing member, an account an admin made) gets the "Choose a username" step before a member page opens. Admin pages, admins, app accounts and blocked accounts are exempt. The setup wizard never asks: the first admin is created without one (`createAccountRecord` with `firstAdmin`, only while the site has no admin) and signs in with their email. |
| U-D5 | Format | 3 to 20 letters, digits or underscores, at least one letter. Unique without regard to case, shown as typed. |
| U-D6 | Reserved | Arc's list plus the app's. A reserved name reads as not available. |
| U-D7 | Storage | `users/{id}.username` and `usernameLower`; lookup `usernames/{lower}` = `{ userDocId, uid, at }`. Closed to every browser. Both record fields are server-written. |
| U-D8 | Uniqueness | Every claim is a Firestore transaction that creates the lookup doc; sign-up writes the lookup and the record in one transaction. |
| U-D9 | Password check | The browser never gets an email for a username. `signInWithUsername` checks the password on the server (Identity Toolkit `accounts:signInWithPassword` with the web API key) and returns a custom token. |
| U-D10 | Accounts covered | Accounts with a password. Others are told to use their email, number or Google. A build with usernames on and `emailSignIn: 'pin'` stops with a message. |
| U-D11 | Forgot password | By username: the code goes to the address on file, shown masked (`a•••@example.com`). |
| U-D12 | Changing | `setUsername` (own, 3 changes a day) and `adminSetUsername`. A changed-away name is free at once. |
| U-D13 | Deleting | Frees the name (`onUserDelete`). |
| U-D14 | Limits | Live check 200 an hour per caller; account check 100 an hour per caller; password 30 an hour per caller and 10 wrong an hour per username. |
| T-D1 | Who sets the version | **The admin**, in Settings, Sign-up and roles: a Terms version (any text), a "What has changed" message, and "Ask members who accepted an earlier version to accept this one". Empty version: nothing recorded. |
| T-D2 | What is stored | `users/{id}.termsAccepted = { version, at }`, server-written, and each acceptance as `users/{id}/terms_acceptances/{id}` (deleted with the account). |
| T-D3 | At sign-up | Every self sign-up records the version: email sign-up (the notice is on the form), and a new Google account through the continue step, which shows the notice. |
| T-D4 | Existing members | With "ask" on, a member whose accepted version differs (or who has none) gets a popup on every page outside the admin area and sign-in: the message, a link to the terms page, Accept and continue, Sign out. App accounts are exempt. |
| S-D1 | Next run | One document, `_system/task_runs`, holds each task's next run time. Each minute the one scheduled function claims the due tasks in a transaction and moves their next run on, then runs them. A missed run catches up once. |
| S-D2 | Timetables | `every`, `hourly`, `daily`, and new `weekly: { day, at }`. `daily` and `weekly` take `zone: 'site'` for the site's time zone; UTC otherwise. |
| S-D3 | A new or changed task | Gets its next run from now; it does not run at once. |
| D-D1 | Switch | The `dark-mode` feature, off by default, turned on with `on: ['dark-mode']` in `src/custom/features.ts`. No admin setting. Off: nothing changes. |
| D-D2 | Choice | Profile, Appearance: Same as device (default), Light, Dark. Kept on the record (`appearance`) and in the browser for the first paint and signed-out pages. |
| D-D3 | Scope | Sign-in page, shared dialogs, member area, admin area. Emails and email previews stay light. The app's own site pages get the theme attribute and supply their own dark colours. |
| D-D4 | How | `data-bs-theme` and `data-arc-theme` on `<html>`; hard-coded colours become Bootstrap theme variables. |

---

## 2. Phases

| Phase | What |
|---|---|
| UT1 | Usernames: the switch, the rule, the lookup, `checkUsername`, `checkUsernameAccount`, sign-up claim, rules. |
| UT2 | Usernames: sign-up field, first step, `signInWithUsername`, Forgot password, continue step and guard. |
| UT3 | Usernames: profile, admin view and edit, delete. |
| UT4 | Terms version. |
| UT5 | Task timetables. |
| UT6 | Dark mode: switch, choice, sign-in page, dialogs. |
| UT7 | Dark mode: member and admin areas. |
| UT8 | Docs, tests, gate, deploy to the dev install, browser check, review. |
