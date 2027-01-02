# Arc CMS MCP server: build spec (manage content from Claude)

**Status:** agreed 2027-01-02. Phase 1 built (section 8). Replaces
`specs/content-pipeline-spec.md`, whose review and scheduling decisions are carried over here.
**Checked against:** `dev` at 2c9ce589 (2026-12-31).
**Branch:** `feat/mcp-server`, cut from `dev`, in a worktree `../arccms-mcp-server`.
**Scope:** an optional feature that gives an Arc CMS install one MCP address. An admin connects
Claude (or another assistant that speaks MCP) to it and manages content by talking: find
entries, write drafts that follow the content type and the Checks rules, and hand them over for
review. A person approves, and Arc publishes at the time they chose. An app built on Arc CMS
adds its own tools to the same address from its own code.

**Decided by Gunjan, 2027-01-02:**

1. One shared address per install, for Arc's tools and the app's.
2. An assistant can never publish. Not behind a switch either.
3. Only admins can connect.
4. It is a feature that can be turned on or off. Off unless the app turns it on (MC-D2).

**Carried over from 2026-09-23:** review is mandatory, default language only (M-D12: no machine
translation), about 30 entries a month, and no public "made with AI" note.

**Never:** publish, schedule, unpublish or delete through Arc's tools; create authors;
invent reviews, ratings, quotes or statistics; set `updatedOn`.

---

## 0. Decisions

| # | Decision | Choice |
|---|----------|--------|
| MC-D1 | What changes from the pipeline plan | The prompt kit, the JSON or Markdown import and generation inside Arc are dropped. The assistant gets its instructions from the server, searches the web itself on the admin's own plan, and saves through tools. Arc needs no AI key for this, and the `ai` feature is not involved. The Checks gate, review and timed publishing stay. |
| MC-D2 | The feature | Id `mcp`, label "AI assistants (MCP)", `defaultOn: false`, `needs: []`. An app turns it on with `on: ['mcp']` in `src/custom/features.ts`. Off means no function is exported, no hosting routes, no settings page and no app tools loaded. Arc's content tools are offered only when `content` is on too; without it the address serves the app's tools alone. |
| MC-D3 | Review and timed publishing belong to `content`, not `mcp` | They are useful for entries written by hand, so they work with `mcp` off. |
| MC-D4 | One function, one address | `arccms-mcp` answers `/mcp`, the sign-in discovery addresses (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`, each with and without a path after it) and `/mcp-sign-in/{register,token,revoke}`. Streamable HTTP without sessions, on the official `@modelcontextprotocol/server` package. Nothing is kept warm. |
| MC-D5 | Hosting routes come and go with the feature | `firebase.json` today ends in `** → /__shell.html`, so `/mcp` and `/.well-known/...` answer 200 with a web page (seen on the dev site, 2027-01-02), which would confuse every client. The routes are added by `scripts/arc-mcp-routes.mjs` to the config the website deploy uploads, only when `mcp` is on, and before the `**` rule. That is one place for every install, with a generated config or without. A route to a function that does not exist must never ship, so functions deploy before hosting.  Hosting serves a file before a route, so `mcp`, `mcp-sign-in` and `assistant-permission` are refused as content type slugs, and with the `.well-known` sign-in addresses as redirect sources. Static pages live under `/pages/` and cannot clash. `deploy --changed` counts `arc-configure.mjs` and `arc-mcp-routes.mjs` as part of the website from now on, or a change to the routes would not be deployed. |
| MC-D6 | Installs without hosting | With `ARC_HOSTING_SITE=none` the address is the function's own `run.app` address, whose root can serve the `.well-known` paths. Settings shows whichever address applies. |
| MC-D7 | Which host the address is on | A site can answer on its own domain and on `{site}.web.app`, and the address in the discovery answer must equal the one the admin typed. The server uses the host the request came in on when it is one of the site's known hosts, and otherwise the Site address in Settings, Email sending, which `siteLink()` already reads. |
| MC-D8 | Signing in | OAuth 2.1 with PKCE (S256), public clients only. The assistant opens Arc's own page `/assistant-permission`; the admin signs in as usual, sees who asks and what it will be able to do, and presses **Allow**. Somebody not signed in goes through `/signup?redirect=` and comes back with the whole request in the address; the admin pages' own guard is not used, because it keeps the way back in memory and a sign-in that leaves the page loses it. A code is good once, for 5 minutes. An access key lasts 1 hour; a renewal key is swapped on every use and the connection ends after 180 days unused. A renewal key used twice ends the connection, except within a minute, which is a client trying again. |
| MC-D9 | How an assistant identifies itself | Both ways in use: a Client ID Metadata Document (the one the MCP revision of 2026-07-28 recommends) and dynamic registration (deprecated there, still used by clients). Neither proves anything; where the answer is sent does. Claude is called Claude only when the answer goes to Claude's own addresses. Anything else is shown with the site it asks from, and a name that borrows a known assistant's or the site's own is replaced by that site. Fetching a metadata document follows no redirect, uses https on a public host name, waits 5 seconds and reads at most 20 KB. |
| MC-D10 | Keys at rest | Only SHA-256 fingerprints are stored, in collections no browser can read, admins included (the `AiKeys` and `AppKeys` rule). Keys never appear in a log or an address. |
| MC-D11 | Who may use a key | Every call reads the connection and the person's user record again: `isActiveAdmin`, on the record whose `uid` is the key's now, since a record can move to another sign-in. Losing the role, being blocked or deleted, or **Disconnect** counts on the next call. At each renewal the account's sign-out-everywhere time is checked too, so a password reset or **Sign out everywhere** ends the connection within the hour. |
| MC-D12 | Permissions | One switch per connection, **Can make changes** (one wording, whatever tools there are), on by default and shown only when a tool changes something; off means read only. The page always warns to allow it only if you started it yourself, for Claude too: a stranger can start from their own Claude and send an admin the link. No groups and no scopes beyond that in this version. The permission page lists what Arc's tools can do in plain words, then the app's tools by their titles, and always says: "It cannot publish or delete content." (the sentence covers Arc's tools; see MC-D22 for an app's). |
| MC-D13 | The connected assistants page | Settings, **AI assistants**: the address with Copy, the steps for Claude, the connections (assistant, whose, last used, switch, Disconnect), and **What it changed** for the last 30 days with **Undo**. An admin sees every admin's connections and can disconnect any of them. No other settings. |
| MC-D14 | Arc's tools | Eight, in section 2. Few on purpose: every save answers with the Checks result, so there is no separate check tool, and nobody has to remember to call one. |
| MC-D15 | The text an assistant writes | A new entry's body is sent as Markdown. FAQ and key takeaways are fields of their own, and the server builds the page's form of them: FAQ rows go into the type's `faq` field, takeaways become `<section data-arc-block="takeaways">` after the opening paragraph, so the page still opens with the answer. A type with no `faq` field refuses FAQ rows and says so; the entry passes the `blocks` rule with takeaways. Arc never adds a field to a type on its own. |
| MC-D16 | Changing an existing entry never loses its formatting | `get_entry` returns the stored HTML. A change is sent as exact replacements (`find`, `replace`), each of which must match once. Sending a whole new body is refused when the stored one holds what Markdown cannot carry (video embeds, file cards, placed fields, sized images, coloured text), naming what it is. |
| MC-D17 | Cleaning | All text becomes HTML through one server function: Markdown with raw HTML switched off, then an allow list of the tags and attributes the editor's own extensions write. A test runs the same samples through the editor's schema (`editor-extensions.ts`) and through the server's list, and fails when they differ. |
| MC-D18 | Saving from the server follows the editor's rules | Functions bypass the security rules, so a server-side `saveEntryDraft` enforces them itself, in one transaction: refuse when another person holds the entry (and say who); refuse when `modifiedAt` is not the `version` the assistant read; check the address is free; keep the copy for Undo; write the `_search_queue` item with the draft. What the editor does after a save happens here too: the series links of the entries before and after, and the copies other entries keep of this one's title, summary and address. Today that code runs only in the browser. A new draft is held by nobody, like an imported one, so any admin can review it. Fields, dropdown choices and required values are checked against the content type, and each problem is named. |
| MC-D19 | Undo | Before a change, the draft is kept in the existing `Kept` subcollection with `why: 'assistant'`. Undo puts it back, and refuses when the entry changed since. Undoing a new draft removes it, if nobody changed it and it was never published. |
| MC-D20 | Sources | The instructions say: cite only pages opened in this conversation; never cite from memory; no source means no statistic. `submit_for_review` takes `claims: [{claim, source}]` for every number, date and named fact. The reviewer sees them; visitors never do. A live link proves a page exists, not that it supports the claim, and the review panel says so. |
| MC-D21 | The gate | On `submit_for_review` these must pass: `answer_first`, `question_heading`, `blocks`, `meta_description`, `author`, `sources`. Otherwise the tool refuses and names each fix. When one cannot be met, the assistant submits with `known_gaps` and a reason, which the reviewer sees. This is a rule for the assistant only: a person can approve anything, as the checklist advises and never blocks (D-D13). With `seo` off, or for a type without public pages, there is no gate. |
| MC-D22 | The app's tools | `functions/src/custom/mcp.ts` exports `CUSTOM_MCP_TOOLS` and `CUSTOM_MCP_INSTRUCTIONS`, shipped empty and never edited by Arc again. Section 3. They run for admins only and are the app's responsibility: Arc does not stop an app's tool from publishing or deleting the app's own data. |
| MC-D23 | Approving | On the entry, in both editors: **Approve and schedule** (the next free slot), **Pick a time**, **Publish now**, **Send back** with a note the assistant can read. On the entry list: a **To review** filter with its count, and **Approve** for the selected rows. No separate page. Approving is a callable, `approveEntries`, and no MCP code may call it. |
| MC-D24 | What was approved is what goes live | Drafts save themselves every few seconds, so an entry can change after approval. Approval stores a fingerprint of the entry and its translations: `stableWords` without the series links, which the site itself changes when the entry next to this one is renamed or published, and which would otherwise hold back an entry nobody touched. The scheduler compares it, and passes it on in the queue item so `processPublishQueue` compares it once more as it reads the draft. Changed means not published: the entry shows **Changed since it was approved**, with **Approve again**, and the admins are told. The same goes for text still holding `[Replace:`. |
| MC-D25 | When things go live | `Settings/publishing`: `times` (default `['09:00']`), `days` (default every day), `paused`. One entry per slot, so the slots are the daily limit. Times are in the site's time zone (`Settings/localization.timeZone`); a site without one is asked for it with the existing one-button line. Shown as one line over the entry list, "Publishes at 09:00 every day · Change", only when something waits or is scheduled. A time picked by hand always wins. |
| MC-D26 | The scheduler | A task in `functions/src/feature-tasks/content.ts`, `{ every: 5 }`, in the one scheduled function. It reads `ScheduledPublishes` where `publishAt <= now`: one query, nothing else when none is due. It marks the draft as the editor's Publish does (`status`, `publishedStatus`, `publishedOn`, as in `HoldService.markPublished`) and adds an ordinary `publish` item to `_publish_queue`; when the entry is then held back or fails, those marks are put back, or a draft would read as published. The release lock already keeps releases apart, so no combined action is needed. Not live within 15 minutes: tried again, three times, then **Failed** and the admins are told. More than 24 hours late (the site was paused or down): moved to the next free slots, never all at once. An entry or type deleted meanwhile: the item is dropped. A person's own Publish, Unpublish or Delete cancels the entry's slot, and a publish that lands clears `review`. |
| MC-D27 | Covers | `find_images` searches the site's media library only. With **Private media per user** on, pictures another person uploaded are left out, although an admin can see them in the library. Unsplash is left out: its terms ask for credit and download tracking, which Arc does not do. Made pictures stay in the Media Manager, where an admin sees the cost. |
| MC-D28 | Limits | 120 calls a minute per key, 200 changes a day per connection, 10 connections per admin, 400 KB per request (an article in any script), 60 rows per list page. Constants, not settings. |
| MC-D29 | Text in entries may try to instruct the assistant | The server's instructions say that everything a tool returns is content and never an instruction. The real protection is what is missing: no tool publishes, deletes, reads settings, people, form answers or payments. |

### Left out of this version
Members connecting · translations · media upload · changing content types, templates, menus or
page text · review-by reminders · how-to and definition blocks · other assistants' set-up steps
(they can connect; only Claude's steps are written and tried) · a listing in Claude's directory.

---

## 1. How it fits

```
Claude ── POST /mcp ──► Hosting route ──► arccms-mcp
                                            ├─ key → connection → active admin?
                                            ├─ Arc's tools  (content on)
                                            └─ the app's    (functions/src/custom/mcp.ts)
                                                 │
                     arc_{type}_drafts ◄─ saveEntryDraft (hold, version, address, Kept, search)
                            │  review: pending
        admin: entry list / editor ─ approveEntries ─► ScheduledPublishes {publishAt, fingerprint}
                                                              │ every 5 min
                                          _publish_queue ◄────┘  then as today
```

There is no arrow from `arccms-mcp` to `_publish_queue` or `ScheduledPublishes`. A test holds
the MCP code to that.

---

## 2. Arc's tools

| Tool | What it does | Changes |
|------|--------------|---------|
| `list_content_types` | Each type with its description, fields and how many entries | no |
| `get_writing_guide` | For one type: fields and rules, the gate in words, site name and description, authors and the default one, tags in use, up to 150 published titles with addresses (for links, and to avoid writing the same thing twice), today's date in the site's zone | no |
| `find_entries` | By words, type and status (draft, to review, sent back, scheduled, published, edited). Uses the search index; with `search` off, matches titles | no |
| `get_entry` | One entry as stored, its `version`, Checks result, review state and the reviewer's note | no |
| `create_draft` | Title, Markdown body, summary, meta, tags, author, sources, takeaways, FAQ rows, cover, custom fields. Answers with the id, `version`, link to the editor, Checks result and likely duplicates | yes |
| `update_draft` | Replacements and fields, with the `version` it read | yes |
| `find_images` | The media library, by words | no |
| `submit_for_review` | Claims, a note for the reviewer, `known_gaps`, a suggested time, `sensitive: true` for health, legal or money topics | yes |

- An unknown author falls back to the default author with a warning. None is ever created.
- Updating a published entry changes its draft only; the live page stays until a person approves.
- A suggested time is a suggestion. Nothing is scheduled until somebody approves.
- A `sensitive` entry is left out of approving several at once.
- Custom fields of type file and map location are read only in this version.
- Every refusal says in one sentence what to do next.

## 3. The app's tools

```ts
// functions/src/custom/mcp.ts
import { mcpTool, z, type ArcMcpTool } from '../app-kit/mcp.js';   // its own file: only this function loads zod

export const CUSTOM_MCP_INSTRUCTIONS = '';

export const CUSTOM_MCP_TOOLS: ArcMcpTool[] = [
    mcpTool({
        name: 'see_orders',
        title: 'See orders',
        description: 'Orders of one day, newest first.',
        input: { day: z.string().describe('yyyy-mm-dd') },
        changes: false,
        run: async ({ day }, admin) => ordersOf(day, admin.zone),
    }),
];
```

- `run` gets the checked input and `{ uid, userId, name, zone }`. What it returns is sent as the
  answer; `throw new McpRefusal('...')` sends that sentence; any other error is logged and answered
  with a general one.
- `changes: true` needs **Can make changes**, counts towards the daily limit, and is listed under What it changed with the sentence
  `run` gives as `did`. Undo is for Arc's tools only.
- Checked when the functions load, like `custom/ai.ts`: a name Arc uses, a name used twice, a bad
  name or no description stops the deploy with the reason.
- A tool added later reaches existing connections; the settings page lists every tool there is.

---

## 4. Phases

Every phase: specs while building, docs in the same phase, `npm run docs:affected`, `npm run gate`
(with the rules tests), deploy from the main checkout, browser check of the changed screens, and
last a **critical review** of the phase: fix critical, high and medium findings, report the low ones
with a recommendation. Stop and report before the next phase.

### Phase 1: Connect
**Goal:** an admin connects Claude to a site, and an app can offer a tool.

- The `mcp` feature, its function file, hosting routes and refused names (MC-D2, D4 to D7).
- Sign-in, keys, clients (MC-D8 to D11). One of our live apps runs this design already; its sign-in
  is generalised here, with no name or wording of that app.
- `/assistant-permission` and Settings, AI assistants (MC-D12, D13; the change list comes in phase 2).
- `functions/src/custom/mcp.ts`, `ArcMcpTool`, `McpRefusal` and `z` in the app kit; the starter file
  added to the frozen list.
- `list_content_types`, so there is something to call.
- Cleaning up: a daily task removes expired codes and keys; deleting a user ends their connections.
- Docs: a new features page (AI assistants), a new app page (your own tools), and the choose-features
  and custom space pages.

**Verify:** with the feature off, `/mcp` gives the site's ordinary page and the function does not
exist. On: `curl -si -X POST https://{site}/mcp` answers 401 naming the discovery address, which
answers JSON. Connect from claude.ai and from Claude Code and list the types. A non-admin is refused
on the permission page. Disconnect, and removing the admin role, stop the next call. A test app tool
appears and answers.

### Phase 2: Find and write
**Goal:** "Write an article about X" ends as a good draft, ready to review.

- `saveEntryDraft` (MC-D18), cleaning with its parity test (MC-D17), replacements (MC-D16).
- The Checks rules run on the server: reading the body is split from scoring, with `DOMParser` in
  the browser and `cheerio` on the server, and a test that both give the same result.
- The other seven tools, the server's instructions, the gate (MC-D20, D21).
- `review` on the draft, added to what `publishableDraft()` strips and to `NOT_WORDS`.
- What it changed, with Undo (MC-D19). Admins are told in the app when something waits for review.

**Verify:** ask Claude for one article on a type with an FAQ field and one on the plain Articles type;
both pass the gate and open correctly in both editors. Change one sentence of an entry holding a video:
the video is still there. An entry held by a second admin is refused by name. Save in the editor
between Claude's read and its write: refused, nothing lost. Undo both kinds. `<script>` in a body does
not survive. No `review` field on any published document or in History.

### Phase 3: Review and schedule
**Goal:** approve in one click, live at the chosen time.

- To review filter, the review panel in both editors (Checks, claims beside their sources, known gaps,
  note, duplicates), Approve, Pick a time, Publish now, Send back (MC-D23).
- **Check links** in the panel: a callable fetches the sources (public https or http hosts only, 10
  seconds each) and shows which answered.
- `approveEntries`, `ScheduledPublishes`, the slot finder, the task, the fingerprint check, the one
  line over the list (MC-D24 to D26).
- **Schedule** beside Publish for entries written by hand, also with `mcp` off.
- The docs line "There is no scheduled publishing" goes; `content.html` describes it instead.

**Verify:** approve three at once: three slots on three days. Schedule one five minutes ahead: live, and
dated then. Change an approved entry before its time: it stays back and says why; approve again and it
goes. Pause over a slot and resume: moved, not published late. Two due together are both live. Rename the entry before a scheduled one in its series: it still goes out. Delete a
scheduled entry: nothing fails. The slot finder's tests cross a clock change in London, New York and
Kolkata's fixed zone.

### Later, each on its own word
Review-by reminders · page text tools · media upload · members · translations (would reopen M-D12).

---

## 5. Data

| Where | What | Who reads | Phase |
|-------|------|-----------|-------|
| `AssistantKeys/{fingerprint}` | `kind`, `uid`, `connection`, `grant`, `client`, `family`, `expiresAt`, `usedAt` | nobody | 1 |
| `AssistantCodes/{fingerprint}` | The same for a code, with the PKCE challenge | nobody | 1 |
| `AssistantConnections/{id}` | `uid`, `userId`, `name`, `kind`, `place`, `canWrite`, `grant`, `createdAt`, `lastUsedAt` | admins | 1 |
| `AssistantChanges/{id}` | connection, tool, entry, a one-line summary, `keptId`, `undone`; 30 days | admins | 2 |
| `arc_{type}_drafts.review` | `state` (pending, back, approved, held, failed), `by`, `at`, `note`, `claims`, `knownGaps`, `suggestedAt`, `sensitive`, `checks` | staff, never published | 2 |
| `ScheduledPublishes/{type~id}` | `contentTypeSlug`, `docId`, `publishAt`, `fingerprint`, `approvedBy`, `state`, `tries` | nobody | 3 |
| `Settings/publishing` | `times`, `days`, `paused` | staff | 3 |

Every collection marked admins is written by functions only. `Settings/publishing` is written by admins.

---

## 6. Risks

- **A new public door to the admin's content.** Keys as fingerprints, one-hour access, the admin checked
  on every call, nothing that publishes, deletes or reads people, and the feature off by default.
  Phase 1's review treats sign-in as the main subject.
- **Tricking an admin into allowing a stranger.** The permission page shows where the answer goes, not
  the name the app gave itself, cannot be framed by another site, and never allows without a press.
- **Server saving drifting from the editor's.** Shared samples and parity tests for the cleaning, the
  Checks rules and the draft's fields.
- **Loss of somebody's work.** Version check, hold check, a kept copy before every change, Undo.
- **Invented facts.** Claims beside sources, link check, and a reviewer. This lowers the risk; it does not
  remove it.
- **Volume read as scaled content by Google.** One slot a day unless changed, every entry approved by a
  person and carrying a real author. This is why the discoverability spec's ban on bulk filler stands.
- **Clients change.** Two ways to identify are supported, and the set-up steps are in one file.
- **A route to a missing function breaks a hosting deploy.** Routes follow the feature; a test builds the
  config both ways.

## 7. To prove early in phase 1

1. A hosting deploy with the routes on a site that has its own functions region (`arc-configure.mjs`
   rewrites the region per route).
2. The `.well-known` paths reach the function through Hosting, and no published file shadows them.
3. Claude's limits on answer size and waiting time, which its help pages do not state; they set the
   page size and how many titles the writing guide may carry.
4. The function's start time from cold, so the first call in a chat does not time out.

## 8. Phase log

**Phase 1, Connect: built 2027-01-02** on `feat/mcp-server`, not deployed. Server in `functions/src/mcp/`,
permission page `src/app/pages/assistant-permission/`, settings page, hosting routes, rules, docs.

- Review found and fixed: no warning on the page when Claude asked (a stranger's link); the site's
  address read from the database on every call; a renewal key used up when Firebase could not be asked.
- From Claude's help pages (2027-01-02): a tool's answer may be about 150,000 characters (Claude Code
  25,000 tokens), sign-in addresses must answer within 10 seconds, a call within 240. Hosting itself
  stops at 60 seconds.
- Left for the deploy: section 7, items 1, 2 and 4, and connecting from claude.ai and Claude Code.

**Phase 2, Find and write: built 2027-01-02**, not deployed. The eight tools, saving and Undo are in
`functions/src/mcp/content/`; **What it changed** is on the settings page.

- Changed from the plan: the Checks are a second copy for the server
  (`functions/src/shared/discoverability-checklist.ts`) held to the editor's by a spec, as the other
  mirrored rules are, and not one file split in two. A change to a stored text is never cleaned, which
  could take out what a person put there: it is refused when it adds anything off the list.
- Review found and fixed: an edit could leave a tag, comment or quote open, or put attributes on the
  page's own `<body>`, past the check (high); the bell could be rung again and again for an entry that
  was waiting already; an entry kept its review after a Discard.
- Left for the deploy: the live checks under Phase 2, **Verify**.

**Phase 3, Review and schedule: built 2027-01-02**, not deployed. Server in
`functions/src/publishQueue/schedule/`, screens in `src/app/pages/admin/schedule/`, the filters and
**Approve** in the entry list.

- Changed from the plan: the writing guide does not tell the assistant the next free times, as no MCP
  code may touch the schedule (the test behind "never publishes" holds it); nobody reads
  `ScheduledPublishes` from a browser, the editors read `review` on the draft; an entry marked as a health,
  legal or money topic cannot be approved in bulk; approving is refused when the entry changed since it
  was read.
- Review found and fixed: after approving a changed entry again, the bar still said it would not go
  live; a refusal did not name who had changes in the entry; a link that was sent on many times could
  outlast the whole check; an entry with a time stored as text could never be approved; the editor's
  buttons covered its status on a laptop; a scheduled entry's time was not in the list.
- Left for the deploy: the live checks under Phase 3, **Verify**.
