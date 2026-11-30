# Private Files: Build Spec (PF, F55)

**Status:** BUILDING 2026-11-28 on `feat/private-files`, cut from `dev` (b209f2c7).

**Scope:**
1. **A closed Storage folder, `private/`**, at the bucket root or under the install's upload
   folder (`arccms/private/...`). No browser reads, lists, writes or deletes anything in it by
   path: not a visitor, not a member, not an editor, not an admin. An app can open a door of its
   own in `storage.app.rules`; the Google Cloud console still shows the files to the project's
   owners.
2. **A server helper in the app kit** (`functions/src/app-kit/privateFiles.ts`): short-lived
   signed links for reading and for uploading, a server-side handle for the app's own functions,
   and a folder delete for the app's cleanups.
3. **Private files for Arc admins.** `/admin/private-files`, open to admins only: browse
   `private/`, view, download and delete a file. Every view and download is a short-lived link the
   server issues after checking the person is an admin right now, and every view, download and
   delete is recorded in `privateFileActivity`, shown on the page's Activity tab.

**Out of scope:** bucket CORS for browser uploads (an app sets it up where its first upload
happens); resumable uploads; folders and per-user private media in the media manager; deleting
a whole folder from the admin page; a check on a deployed project (the first real signed link is
checked by the first app that uses it).

---

## 1. Decision log

| # | Decision | Choice |
|---|----------|--------|
| PF-D1 | The folder's name | **`private/`**, at the bucket root or under the install's upload folder (`{prefix}private/`). The server helper always adds the upload folder: an app writes paths from `private/`. In the rules, a folder named `private` in the first or second level is closed, the same two levels `isOwnFolder()` covers. |
| PF-D2 | Who reaches it | **Nobody from a browser, admins included.** The rules give no `get`, `list`, `create`, `update` or `delete` under `private/` to anyone, so no browser reaches them by path. One thing skips rules: a Firebase download token (`&token=`, made by the Firebase console's Storage page or `getDownloadURL()`). The docs say never to give one to a private file, and `openPrivateFile` removes any token a file carries before it links it (review, 2026-11-28). Admins view, download and delete through the server (PF-D7). Editors get no access. The project's owners still see everything in the Google Cloud console, which rules do not govern. |
| PF-D3 | How core rules are kept out | A new check, `isPrivateFolder(name)`, and the exclusion on **every core rule that could match a `private` path**: the folder listing rule (`/{first}/{name}`), the catch-all (`/{first}/{second}/{rest=**}`: get, list, write, delete) for `private` in the first or second level, and the rules that start with `{prefix}` (library files, per-user folders, feedback uploads, email log files, AI record files, files AI made) when `prefix` is `private`. It cannot simply join `isOwnFolder()`, because admins may list and read those folders. An app's rule in `storage.app.rules` can still open a path: a request is allowed when any rule allows it. |
| PF-D4 | How long links last | **15 minutes by default, 1 hour at most**, for reading and for uploading. A longer `expiresInSeconds` is cut to 1 hour, whatever the app asks; a value that is not a positive whole number is refused. |
| PF-D5 | Uploads | **A signed upload form (a V4 POST policy), not a signed address.** The form fixes the exact object name (`key`), the content type (`Content-Type`, an exact match) and the size (`content-length-range`, 1 byte to `maxBytes`), and Storage itself refuses anything else. A plain signed upload address cannot enforce a size, so a leaked one could fill the bucket. `contentType` and `maxBytes` are required for an upload link. |
| PF-D6 | The app kit's exports | **`privateFileLink(path, options)`**, **`privateFile(path)`** and **`deletePrivateFolder(folder)`**. All refuse any path outside `private/`: a leading `/`, a `\`, empty, `.` or `..` parts, a first part other than `private` (`privatex/y`), a bare `private/`, and control characters. `downloadName` sets the name a download saves as (`Content-Disposition: attachment`), with quotes, slashes, control and other unsafe characters removed; with no usable name left, the file's own name is used. |
| PF-D7 | Admin access | **Four admin callables**, `listPrivateFiles`, `openPrivateFile`, `deletePrivateFile` and `listPrivateFileActivity`. Each checks the caller's role **as it is now in Firebase Auth** (`owner.getUser()`: the `arccms_role` claim is `admin` and the account is not disabled), never only the role in the caller's token, so removing someone's admin role stops their access at once. A link already handed out lasts its few minutes. |
| PF-D8 | The record | **`privateFileActivity`**, a core collection: the admin's Auth uid and email, the action (`view`, `download`, `delete`), the file's path, size and type, and the time (`at`). Written by the functions only. Admins read it through `listPrivateFileActivity` (50 per page, by admin and action), which checks the role on the account like the other callables; the rules keep it from every browser, admins included, so removing the admin role ends access at once, not when the token refreshes (low item, 2026-11-29: it was an admin `read` rule). Browsing folders is not recorded (it shows names and sizes only). |
| PF-D9 | Record before link | **No file is opened or deleted unrecorded.** `openPrivateFile` signs the link, writes the entry, then answers: when the entry cannot be written, the link is never returned. `deletePrivateFile` writes the entry, then deletes; a delete that fails marks the entry `failed: true`. |
| PF-D10 | How long the record is kept | **365 days.** A daily core task, `purgePrivateFileActivity` (03:45 UTC), deletes older entries. |
| PF-D11 | Setup problems | **Reported plainly, with the fix.** A signed link fails for the same two reasons as phone sign-in's token: the functions' service account lacks the Service Account Token Creator role, or the IAM Service Account Credentials API is off. The helper names which (`signingProblem()`) and attaches this project's fix command and console link (`signingFix()`, both from `functions/src/auth/signInSetup.ts`) to the error it throws (`code: 'private-files/signing-setup'`). The callables answer `failed-precondition` with reason `signing-setup` and the fix; the page shows it to the admin. |
| PF-D12 | Deleting from the page | **One file at a time, after a confirmation** that names the file and says it cannot be undone. No folder delete on the page: an app's cleanups use `deletePrivateFolder`. |
| PF-D13 | Listing | **One folder level at a time**, subfolders then files (name, size, type, date), 100 per page, with a page token for **Load more**. Paths in and out of the callables are written from `private/`; the upload folder never shows. |
| PF-D14 | The emulator | See section 6: a local emulator cannot sign. With the Functions emulator **and** the Storage emulator both running (`FUNCTIONS_EMULATOR=true` and `FIREBASE_STORAGE_EMULATOR_HOST` set), the helper gives plain emulator links instead. Never in a deployed project, where neither variable is set. |
| PF-D15 | The menu | **Private files**, id `private-files`, right below Media, for admins only (`allowRoles: ['admin']`). The route guard admits admins only, and the callables check again: an app that shows the item to editors gives them nothing. |
| PF-D16 | Viewing | Images, video, audio and PDFs open in a viewer on the page; any other type offers Download only. |
| PF-D17 | Feature switch | **None.** Like the media library, private files are always there (`admin/private-files` is a core URL). |
| PF-D19 | The upload folder | The rules close `private` in the first two levels only, and the core rules for `users/`, `email-logs/`, `ai-calls/` and `ai-files/` open the next level to admins, `avatars/{uid}/` to the account with that uid. So the helper refuses (every call throws, naming `ARC_STORAGE_PREFIX`) an upload folder that is nested, has characters other than letters, digits, `_` and `-` (what `npm run arc:configure` takes), or is one of those five names (`RESERVED_UPLOAD_FOLDERS`, which `scripts/arc-configure.mjs` also refuses, a test keeping the two lists equal). The admin callables for files refuse with `failed-precondition`, reason `upload-folder`, and the page says the setting is why (2026-11-29). |
| PF-D20 | Names made outside Arc CMS | `listPrivateFiles` marks a file whose path the callables would refuse (`private/a//b`, a control character) `openable: false`; the page lists it without View, Download or Delete and points to the Cloud console (2026-11-29). |
| PF-D18 | App rules under the upload folder | An app's Storage rule that starts with a folder wildcard (`match /{prefix}/...`) also matches `private/...`. The rules build (`scripts/arc-rules-build.mjs`, `checkAppRules`) refuses one that grants anything without `!isPrivateFolder(prefix)` in its conditions, naming the line and the clause to add (review, 2026-11-28). |

---

## 2. Rules

| Path shape | Before | After |
|---|---|---|
| `private/...`, `{prefix}/private/...`: get | Anyone (catch-all) | Nobody |
| same: list | Admins anywhere, editors outside own folders | Nobody |
| same: create, update, delete | Staff, by type | Nobody |
| `private/mediaFiles/{file}` | Anyone reads, staff write library files | Nobody |
| `private/users/{id}/...` | Owner and admins read | Nobody |
| `private/users/{id}/feedback/{f}/{file}` | Owner creates, admins delete | Nobody |
| `private/email-logs/...`, `private/ai-calls/...`, `private/ai-files/...` | Admins read | Nobody |
| `privates/...`, `my-private/...`, `private.pdf`, `mediaFiles/...`, `users/{own}/...` | As before | As before |
| `privateFileActivity/{id}` (Firestore) | (new) | No browser reads or writes, admins included (admins read through `listPrivateFileActivity`) |

An app's own rule in `storage.app.rules` (injected at `@arc-app-rules`) still opens a path in
`private/` when it says so: shown by `tests/rules/app-rules-helpers.spec.ts`.

## 3. The helper's API

```ts
import { privateFileLink, privateFile, deletePrivateFolder } from '../app-kit/index.js';

// Reading: a link that works for 15 minutes (1 hour at most).
const view = await privateFileLink('private/invoices/2026/inv-42.pdf');
const download = await privateFileLink('private/invoices/2026/inv-42.pdf', { downloadName: 'Invoice 42.pdf' });
// { action: 'read', path, url, expiresAt }

// Uploading: a form the browser posts to `url` with `fields`, then the file as `file`, last.
const upload = await privateFileLink('private/invoices/2026/inv-43.pdf', {
    action: 'write', contentType: 'application/pdf', maxBytes: 10 * 1024 * 1024,
});
// { action: 'write', path, url, fields, contentType, maxBytes, expiresAt }

// On the server: the file itself (a Cloud Storage File), and a folder's cleanup.
await privateFile('private/invoices/2026/inv-42.pdf').save(bytes, { contentType: 'application/pdf' });
await deletePrivateFolder('private/invoices/2026');
```

## 4. Tests

- `tests/rules/storage.rules.spec.ts`, `the private folder`: signed out, member, member who owns
  the user record, editor and admin each cannot get, list, create, update or delete in every path
  shape of section 2; nearby paths keep today's behaviour.
- `tests/rules/app-rules-helpers.spec.ts`: an app rule opens a path inside `private/`.
- `tests/rules/firestore.rules.spec.ts`: `privateFileActivity`, no browser reads or writes it,
  admins included.
- `functions/src/__tests__/privateFiles.spec.ts`: the helper, with the bucket stubbed.
- `functions/src/__tests__/privateFileAdmin.spec.ts`: the callables (the record's reading too) and the cleanup.
- `functions/src/__tests__/appKit.spec.ts`: the three exports, in step with `docs/app/app-kit.html`.
- `src/app/pages/admin/(private-files)/private-files.page.spec.ts`: the page; the menu item and
  the route guard in their own specs.

## 5. Baseline (step 2)

`npm run gate` on an untouched worktree of `dev` at b209f2c7 (2026-11-28; the Mac was shared with
other test runs, load 19.5, and froze for 1077 s during the run): docs checks and type check pass;
the suite failed 7 of 12300.

- 6 timeouts in specs this work does not touch: `public-content-types.spec.ts`,
  `notifications.page.spec.ts`, `phone-country.component.spec.ts`, `media.page.ai.spec.ts`,
  `media.page.files.spec.ts`, `editor-pickers.spec.ts`.
- 1 assertion: `content-list.component.spec.ts`, "runs the template's scripts again after the cards
  were drawn, once per draw" (called 2 times, expected 1).

Each was run again on its own afterwards: see the note in the pull request.

## 6. The emulator (step 9)

Checked 2026-11-28 with the Storage emulator of Firebase CLI 15.24 and the Admin SDK
(`@google-cloud/storage` 7.22), no service account key:

- **Signing fails.** `getSignedUrl()` and `generateSignedPostPolicyV4()` both throw
  `SigningError: Cannot sign data without client_email`: with local credentials there is nothing to
  sign with, and the emulator offers no signing of its own.
- **The Firebase address checks the rules.** `GET /v0/b/{bucket}/o/{path}?alt=media` answers 403
  for `private/...` (the rules refuse it), so a plain Firebase link cannot stand in.
- **The Cloud Storage address does not.** `GET /storage/v1/b/{bucket}/o/{path}?alt=media` (and
  `/download/storage/v1/...`, and `/{bucket}/{path}`) serves the file with no rules and no auth,
  and answers CORS for a local page. It serves the file as `attachment`.
- **The upload form works unsigned.** A `multipart/form-data` POST to `/{bucket}` with `key`,
  `Content-Type` and `file` stores the file (204) with that type, the same shape as the signed V4
  form. The emulator checks no policy, so neither the type nor the size is enforced there.

So, as PF-D14 says, with `FUNCTIONS_EMULATOR=true` and `FIREBASE_STORAGE_EMULATOR_HOST` set the
helper returns `http://{host}/storage/v1/b/{bucket}/o/{path}?alt=media` (with
`response-content-disposition` for a download) and the unsigned form at `http://{host}/{bucket}`.
Deployed functions never have `FUNCTIONS_EMULATOR`, so they always sign. An app's local
development works the same as deployed except that uploads are not limited and links do not end.

## 7. Core check (step 10)

Every place core lists, serves, copies or deletes a bucket file, checked on this branch:

| Where | Reaches `private/`? |
|---|---|
| Media library (`media`, `mediaFiles` in Firestore; `media-files.service.ts`) | No: it lists Firestore, never Storage. |
| `readMediaImage`, `readMediaFile` (admin callables) | No: only `{prefix}mediaImages/{name}` or `{prefix}mediaFiles/{name}`, from the media document, one level deep. |
| Data, Export files | No: the media library's documents and their paths only. |
| Data, Import files (browser upload to a typed folder) | No: the rules refuse every write under `private/`. |
| Feedback, Email logs, Settings AI (browser `getDownloadURL` / `getBlob`) | No: their own folders, and the rules refuse `private/` to every browser. |
| Account deletion (`onUserDelete`) | No: deletes `{prefix}users/{id}/` and `avatars/{uid}/` only. An app deletes its own private files (docs say so). |
| AI cleanup (`cleanUpAi`, `purgeAiFiles`, the cache) | No: `ai-files/`, `ai-calls/` and the paths its own records name. |
| `readAiFile` (admin callable, Settings AI) | **Was yes**: it served any file an `AiCalls` record names, so a purpose whose `saveTo` is in `private/` (or a file moved there with `moveAiFile`) opened for an admin with no record. Fixed: it refuses a path in a folder named `private` (first or second level, as the rules), pointing to Private files. Test: `functions/src/__tests__/privateFolderReach.spec.ts`. |
| `askAi` input files, `sendAppEmail` attachments, `moveAiFile` | Only when the app's own functions name a private path. That is the app's choice on the server; an email attachment is then copied to `email-logs/`, which admins read in Email logs. |

Nothing in core lists the bucket root or walks it.

## 8. Upgrade note

An install that already keeps files in a folder named `private` (at the bucket root, under the
upload folder, or as the second folder of any path, such as `site/private/`) loses public read
there after the next rules deploy, and its staff can no longer list, write or delete there from
the admin. Move those files first, or open the folder again in `storage.app.rules`.
