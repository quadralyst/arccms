# Private Media per User: Build Spec (PM)

**Status:** BUILDING 2026-12-17 on `feat/private-media-per-user`, cut from `dev` (6faacdd7).

**Why:** an app built on Arc CMS (QA, 2026-12-17) found that every person who can use the media
library sees, picks and deletes every other person's uploads. Private Files (F55,
`specs/private-files-spec.md`) left "per-user private media in the media manager" out of scope:
`media` and `mediaFiles` have no owner, and the rules open both to every editor.

**Scope:**
1. **An owner on every new library item.** `ownerUid` (the uploader's Firebase Auth uid) on every
   new `media` and `mediaFiles` document, and `arcOwnerUid` in the custom metadata of every file
   the library stores. Written at upload; no browser can change it afterwards.
2. **A setting, off by default: "Private media per user"** (Settings, Misc, Media upload). When it
   is on, an editor sees, picks, edits and deletes only their own uploads in the media library,
   the picker dialog and the Files tab. Admins see and manage everything. Items with no owner
   (uploaded before this) are for admins only while it is on.
3. **Firestore rules** for `media` and `mediaFiles` that enforce the same thing.
4. **Storage rules** for the library's files that stop an editor overwriting, changing or
   deleting another person's file by its path while the setting is on, with no cross-service
   rule (no Firestore read from Storage rules).
5. **A sync function** that marks the library's files when the setting goes on and unmarks them
   when it goes off.

**Out of scope:** making the files themselves secret (images are served on public pages, so a
library file stays readable by anyone with its address; that is what Private Files is for);
hiding file names from an editor who lists the library folders in Storage (names only, as today);
opening the Media page to editors (core keeps it admin-only; an app that gives editors a page
with the library opens its own route); handing an item to another owner; folders.

---

## 0. Backwards compatibility (the requirement, 2026-12-17)

The change must not affect existing Arc CMS sites, their users or their data. So:

| Area | With the setting off (every existing site after the update) |
|---|---|
| Firestore rules, `media` and `mediaFiles` | Admins and editors may do what they may today. The one new refusal: a new document cannot name an owner other than its writer (nothing writes `ownerUid` today). |
| Storage rules | Every file without the owner-only mark behaves as today. Files get the mark only while the setting is on, and lose it when it goes off. The one new refusal: an upload cannot name another person as its owner in its metadata (nothing writes it today). |
| Existing documents and files | Never rewritten in Firestore. No migration, no backfill. Files in Storage change metadata only when an admin turns the setting on (section 5). |
| Indexes | None added. An editor's own items are read with one equality filter (`ownerUid ==`), which Firestore's automatic index serves, and sorted in the browser. |
| Deploys | No new permission. No cross-service rule, which needs a one-time IAM grant per project and, without it, refuses every editor's upload and delete. One new Firestore trigger (`syncMediaOwnerMarks`) that does nothing unless the setting changes. |
| Old browser tabs | A tab still running the previous build writes documents without `ownerUid`; with the setting off they are accepted as before. Once an admin turns it on, an editor's old tab needs a reload to upload. |
| Cost | An editor's read or write of a library document costs one extra document read (the setting) in the rules; an admin's costs nothing extra (the admin check comes first). |

---

## 1. Decision log

| # | Decision | Choice |
|---|----------|--------|
| PM-D1 | The owner field | **`ownerUid`, a new field, the uploader's Auth uid.** Not `createdBy`: the browser writes it with no rule behind it, some documents have it empty, and other code may read it. Auth uid, not the `arccms_uid` record id, because the rules compare it with `request.auth.uid` at no cost and `privateFileActivity` (PF-D8) records the same id. |
| PM-D2 | Who writes it | **The browser, checked by the rules.** `MediaManagerService` and `MediaFilesService` add it to every `add` and `addBatch` (so every caller is covered: the library's uploads, crops, PDF images, AI pictures, the rich text editor's uploads), and Data, Import files adds it to its own writes. The rules accept a new document only when `ownerUid` is the writer's own uid; with the setting off, also one with no `ownerUid` (old tabs, section 0). No update may add, change or remove it, admins included. |
| PM-D3 | The setting | **`mediaPrivatePerUser` in `Settings/misc`**, a boolean, absent (off) by default. Admins write it (the Settings catch-all); everyone may read `misc` already. A switch in Settings, Misc, Media upload, saved with the other media settings. |
| PM-D4 | Who counts as an admin | **The `arccms_role` claim, `admin`**, as every rule. The browser reads the same claim from the ID token (`getIdTokenResult`), never the users record, so the screen and the rules always agree. Any other staff role the rules let into the library (`editor`) is an editor here. |
| PM-D5 | What an editor sees with the setting on | **Their own items only**, in every list the library shows: My uploads and its search, the Files tab and its search, the PDF tab's list, and the "same PDF already kept" check. Each reads `where('ownerUid', '==', uid)` with no `orderBy`, so no composite index is needed (section 0); the browser sorts newest first and pages the list itself, reading the list once for the first page and reusing it for the pages after (`OwnListCache`). Admins keep the server-paged lists of today. |
| PM-D6 | Items with no owner | **Admins only while the setting is on.** An editor's rule check reads `resource.data.ownerUid`, which a document without it fails. With the setting off they are everyone's, as today. |
| PM-D7 | Firestore rules | `get`, `list`, `update`, `delete`: `isAdmin()`, or `isEditor()` and (setting off, or `ownerUid` is the caller). `create`: `isEditor()` and (`ownerUid` is the caller, or no `ownerUid` and (admin or setting off)). `update` also keeps `ownerUid` exactly as it was. The setting is read with `exists()` then `get()` on `Settings/misc`, so a site with no `misc` document counts as off. |
| PM-D8 | Storage: how the rules know | **From the file itself, never from Firestore.** Two custom metadata keys: `arcOwnerUid` (who uploaded it, written at every library upload) and `arcOwnerOnly` (`'true'` while the setting is on). A file marked `arcOwnerOnly` may be overwritten, changed or deleted only by an admin or the person in its `arcOwnerUid`; a mark with no owner is for admins only. A file without the mark behaves as today. A cross-service rule (`firestore.get`) would read the setting directly, but it needs an IAM grant on every project at its next deploy, and without that grant it refuses every editor's write: a risk to every existing site (section 0). |
| PM-D9 | Storage: what the rules check | `create` (a new file, or new content over a file): `arcOwnerUid`, when given, is the caller (admins exempt), and a file already there with the mark is the caller's or the caller is an admin. `update` (metadata only): the same check on the file there, and a non-admin keeps both keys as they were. `delete`: the same check. On the catch-all (where `mediaImages/` lives) and on both `mediaFiles` rules. Reads and lists are unchanged (PM, out of scope). |
| PM-D10 | Marking at upload | **The browser marks what it uploads while the setting is on** (`FileUploadService` and Data, Import files ask `MediaOwnerService` for the metadata). It always writes `arcOwnerUid`; it adds `arcOwnerOnly: 'true'` only while the setting is on. |
| PM-D11 | Marking when the setting changes | **`syncMediaOwnerMarks`**, a Firestore trigger on `Settings/misc`. When `mediaPrivatePerUser` changes it walks `{prefix}mediaImages/` and `{prefix}mediaFiles/` and sets `arcOwnerOnly: 'true'` on every file (on) or removes it (off), touching only files that need it. Before each page of 500 it reads the setting again and stops if it has changed; after each pass it reads it again and, if it moved, makes a pass toward the new value itself, so a run overtaken by a newer one never leaves its last files the wrong way (found in review: on, then off a moment later, could leave files marked with the setting off). Once the setting holds, one more pass two minutes after the change catches files uploaded from a page that still held the old value. At most six passes. It retries on failure (`retry: true`), which is safe because it only ever moves files toward the current setting. 540 s timeout. No Storage trigger: the repo has none, and the first would need new Eventarc permissions on every project's first deploy (section 0). |
| PM-D12 | What an editor's tab gets wrong | **Nothing the rules let through.** The browser's choice of list (own or all) only decides which query it sends; the rules refuse an editor's unfiltered list while the setting is on. A tab that read the setting as off before it was turned on gets "did not load" and the next load reads it again (`MediaOwnerService` keeps the setting for 30 s for lists, 5 s for an upload's metadata, so an upload just after the change carries the right mark). Settings, Misc saves the switch only once it has read the stored value or the admin set it, so a save after a failed read never turns it off unseen. |
| PM-D13 | The server's reads | `readMediaImage`, `readMediaFile`, `mediaUsage` and `generateMediaImages` are admin only (`requireAdmin`), and admins see everything: no change. Data, Export files and Import files are admin pages: no change but the owner on imports. The published site reads files by their URLs and never the library documents. Section 7 lists each. |
| PM-D14 | The notice | With the setting on, an editor's library says so under its tabs: "Only your own uploads are shown here." Admins see no notice. |
| PM-D15 | Imports | **The importer owns what they import.** A manifest's `ownerUid` is never copied (the import picks title, alt and notes only), since a uid from another project means nothing here. |
| PM-D17 | Data, Import data (JSON) | **An item keeps the owner it has on this site** (found in review: the rules refused an export's `ownerUid` from another project, or one that differed from the stored one, with the setting off too). `keepMediaOwner` sets it before the write: an existing item keeps its stored owner or none; a new item keeps the file's owner only when that is the importer, otherwise it has none (admins only while the setting is on). |
| PM-D16 | The Media page | **Stays admin only**, as today. The library component (the page and the picker dialog) follows the setting wherever an app shows it to editors. |

---

## 2. Rules

### Firestore, `media/{id}` and `mediaFiles/{id}`

| Caller | Setting | Before | After |
|---|---|---|---|
| Signed out, member, host app admin (`role` claim only) | any | Nothing | Nothing |
| Admin | any | Everything | Everything; a new document's `ownerUid` must be their own or absent; nobody changes `ownerUid` |
| Editor | off | Everything | Everything, as today; a new document's `ownerUid` must be their own or absent; nobody changes `ownerUid` |
| Editor | on | Everything | Own items only (get, list with `ownerUid ==` themselves, update, delete). Others' and ownerless items refused; an item that is not there is a plain not-found, as before. Create only with `ownerUid` themselves |

### Storage, `{prefix}mediaImages/...`, `{prefix}mediaFiles/{file}` (and any file carrying the mark)

| Caller | File | Before | After |
|---|---|---|---|
| Anyone | any | `get` | `get` (unchanged) |
| Admin | any | write, delete | write, delete (unchanged) |
| Editor | no `arcOwnerOnly` mark | write, delete | write, delete (unchanged) |
| Editor | marked, own `arcOwnerUid` | write, delete | write, delete; a metadata change keeps both keys |
| Editor | marked, another's or no owner | write, delete | Nothing but `get` and `list` |
| Editor | new upload naming another `arcOwnerUid` | (never happened) | Refused |
| `private/` (F55) | any | Closed | Closed (unchanged) |

## 3. The browser

- `src/shared/utils/media-owner.ts`: the plain logic. `libraryScope(claims, uid, privatePerUser)`
  answers `{ all: true }` or `{ ownerUid }`; `ownerUploadMetadata(uid, privatePerUser)`;
  `newestFirst(items)`; `pageAfter(items, pageSize, afterId)`.
- `src/shared/services/media-owner.service.ts`: `MediaOwnerService`, which reads the setting
  (kept 30 s) and the caller's claims, and gives `scope()`, `uid()` and `uploadMetadata()`.
- `MediaManagerService`, `MediaFilesService`: own lists when the scope says so; `ownerUid` on
  every add.
- `FileUploadService`, `ImportFilesService`: the metadata on every library upload; `ownerUid` on
  the import's own writes.
- Settings, Misc: the switch. The library: the notice.

## 4. Tests

- `tests/rules/firestore.rules.spec.ts`, `media library owners (PM)`: section 2's Firestore table,
  for both collections, with the setting absent, off and on: today's cases with the setting off,
  own and others' items, ownerless items, list with and without the owner filter, create with
  and without `ownerUid` and with another uid, `ownerUid` changed or removed by an editor and by
  an admin.
- `tests/rules/storage.rules.spec.ts`, `media library owners (PM)`: section 2's Storage table, in
  `mediaImages/`, `arccms/mediaImages/`, `mediaFiles/` and `arccms/mediaFiles/`.
- `functions/src/integrations/syncMediaOwnerMarks.spec.ts`: the trigger, with the bucket stubbed:
  only a change of the setting starts it, it marks and unmarks only what needs it, both folders
  under the upload folder, pages, and stops when the setting moves again.
- `src/shared/utils/media-owner.spec.ts`: the logic.
- `src/shared/services/media-owner.service.spec.ts`: the service (claims, setting, the 30 s keep,
  a failed read).
- `media-manager.service.spec.ts`, `media-files.service.spec.ts`: own lists, paging, search
  lists, `ownerUid` on every add.
- `src/shared/services/file-upload.service.spec.ts` and
  `src/app/pages/admin/(data)/import-files/import-files.service.spec.ts`: the metadata on uploads
  (none on a profile photo), the owner on imports, the mark only in the library's folders.
- `misc-settings.page.spec.ts`: the switch is saved with the media settings.
- `media.page.spec.ts`: the notice for an editor with the setting on, none for an admin.

## 5. Turning it on for an existing site

1. Deploy this version (rules, functions, hosting) as usual. Nothing changes yet.
2. An admin turns on Settings, Misc, Media upload, "Private media per user", and saves.
3. `syncMediaOwnerMarks` marks every library file in Storage. Until it finishes (seconds for a
   small library, a few minutes for tens of thousands of files), an editor who knows a file's
   path could still delete an unmarked one directly; the library itself already hides them.
   Two minutes after the change it makes one more pass for late uploads. A file whose upload
   started before the change and finished more than two minutes after it stays unmarked
   until the setting is next saved (known limit).
4. Every upload from before this version has no owner and is now for admins only. An admin can
   still use and delete it; there is no way to hand it to an editor (out of scope).

Turning it off removes the marks the same way, and editors see everything again.

## 6. Baseline (step 2)

`npm run gate -- --force` on an untouched worktree of `dev` at 6faacdd7 (2026-12-17): docs checks
and type check pass; the suite passed 12928 tests in 798 files; the rules tests passed 185 (run
again on their own after the first run met this branch's emulator on the same port).

## 7. Core check

Every place core reads the media library, checked on this branch:

| Where | Who | With the setting on |
|---|---|---|
| Media page, My uploads and search (`MediaManagerService`) | Admins (route) | All items |
| Picker dialog (the same component) | Whoever the caller's page admits | Admins all, editors own (PM-D5) |
| Files tab, PDF tab, "same PDF" check (`MediaFilesService`) | As above | As above |
| `readMediaImage`, `readMediaFile` (crop, take an image from a PDF) | Admin callables | Admins only, unchanged |
| `mediaUsage` (asked before a delete) | Admin callable | Unchanged |
| `generateMediaImages` (Create with AI, Edit with AI) | Admin callable | Unchanged; the page saves a picture as an ordinary upload, owned by the admin |
| Data, Export files | Admin page | All items |
| Data, Import files | Admin page | Owned by the importer (PM-D15) |
| Data, Import data (JSON) | Admin page | Keeps the owner on this site (PM-D17) |
| Dashboard's media count | Admin page | All items |
| `image-attributes.ts` (published pages' image sizes) | Server, Admin SDK | Unchanged: reads sizes, shows nothing of the library |
| Published pages, SSR | Anyone | File URLs only, unchanged |

## 8. Browser test (2026-12-17)

Run against the local emulators (auth, Firestore, Storage, functions) with a demo project, one admin and two editors. The functions emulator loads this repo's top-level-await functions only with `NODE_OPTIONS=--no-experimental-require-module`. Editors need the media route opened to them for the test only; the core route stays admins only.

| Check | Result |
| --- | --- |
| Setting off: admin, editor A and editor B upload images and a PDF | Every document has `ownerUid`; every size and PDF thumbnail has `arcOwnerUid`, no mark |
| Setting off: editor A opens Media | Sees every upload, no notice (as before) |
| Admin turns the setting on in Settings, Branding and uploads | Switch was off by default; the sync marked all library files, the old file with no owner too, and logged its late pass |
| Setting on: admin | Sees every image, no notice |
| Setting on: editor A | Sees only their own image and PDF, with the notice; search finds only their own |
| Setting on: editor A's token, Firestore REST | Reads, list, rename, delete and owner change of others' items refused; own list, read and rename allowed |
| Setting on: editor A's token, Storage (Firebase endpoint) | Deleting, changing or writing over another's file, naming another as owner, and unmarking their own file refused; public reads by path still work |
| Setting on: editor A deletes their own image | All four sizes gone from Storage |
| Setting on: editor A uploads | New sizes carry the owner and the mark |
| Admin turns the setting off | Every mark removed within seconds, the old file back to no metadata; editor A sees everyone's uploads again |

The storage emulator's Google Cloud JSON upload endpoint (`/upload/storage/v1/...`) does not apply security rules, so writes sent there succeed whatever the rules say. Only the Firebase endpoint (`/v0/b/...`), which the app and the SDK use, tests the rules.
