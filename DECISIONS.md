# DECISIONS

Assumptions, deviations from *iMEX Self-Service Configuration POC — Build Instructions* (25 Sep 2026), and ThingsBoard quirks found.

## Environment

- **ThingsBoard:** `https://demo.thingsboard.io`, **CE 4.3.0.3DEMO** (from `/api/system/info`). Shared public server, so all data is fictional.
- REST paths were checked against `/v3/api-docs` on the instance before use.
- The tenant already contains ThingsBoard's own demo entities (33 devices, customers A/B/C and others). The POC never touches them because everything we create carries `poc=true`.

## Decisions

### D-001 Phase 1 scripts run in the browser, from the same code
The build agent's cloud workspace can't reach demo.thingsboard.io (blocked by the org's network policy), and it can't run commands on the user's PC. So Phase 1 was run inside the logged-in ThingsBoard page:

- `npm run build:browser` bundles `scripts/lib/*` into `scripts/output/poc-browser.js`.
- The bundle uses that page's tenant-admin JWT (`localStorage.jwt_token`), so no password was typed or stored by the agent.

The Node entry points (`npm run setup:tb`, `backfill`, `simulator`, `teardown`) run the same library code with `.env` credentials, and are the intended way to run from Phase 2 on.

A consequence: **the live simulator currently runs inside a browser tab.** It stops if that tab reloads. For anything longer-lived, run `npm run simulator` on a PC.

### D-002 No ThingsBoard customer users — SUPERSEDED by D-010
*Kept for history. The user decided against an external service, so app users are ThingsBoard customer users after all (D-010). The risk described here is real and is now handled as described in D-012.*

In CE, a customer user can log in to the ThingsBoard UI or REST API directly. From there they see every device assigned to the customer and can act on alarms, which bypasses our node scope, our role permissions and our audit log. That breaks proofs 4 and 5.

So app users live only in the config service's own database (password hashes, roles, scopes), and the service uses the tenant service account for every ThingsBoard call.

- The three sample users are listed in `scripts/lib/model.ts` (`APP_USERS`). They are seeded into SQLite in Phase 2, with local one-time activation links instead of ThingsBoard activation links.
- This also drops "keep the user's ThingsBoard JWT server-side" from 5.1, because there isn't one.

### D-003 Alarm rules: dynamic threshold, clear rule, propagation
- **Create rule:** `key > threshold`. The threshold is a dynamic value from the device's **server attribute** `thr_*` (source `CURRENT_DEVICE`, no inherit), with the spec default used when the attribute is missing.
- **Clear rule (added; missing from the spec):** `key <= same threshold`. Without a clear rule, device-profile alarms never clear.
- **Propagation:** alarms propagate up `Contains` relations, so site and root assets also see them (useful for Map marker colours). Propagation to owner and tenant is off.
- ThingsBoard 4.3 also offers alarm rules as `ALARM` calculated fields. We kept device-profile rules because the root rule chain on this tenant still has the Device Profile node. Revisit if the target production version drops profile alarms.

### D-004 Backfill via the tenant REST API, not the device API
The backfill posts to `POST /api/plugins/telemetry/DEVICE/{id}/timeseries/ANY`, in batches of 200 with a 1 s pause. That endpoint saves directly, without the rule engine, so history doesn't create alarms. The generator also never exceeds thresholds during backfill (covered by unit tests).

- The backfill ends 10 minutes before "now", so live data owns the latest values.
- The live simulator uses the device transport API (`/api/v1/{token}/telemetry`), which goes through the rule engine and profile alarm rules.

### D-005 POC marker on profiles
Asset and device profiles can't hold attributes. They carry `[poc=true]` in their description instead. Setup refuses to reuse a same-named profile without the marker, and teardown only deletes profiles that have it.

### D-006 Setup refuses to adopt non-POC entities
If an asset, device or customer with a POC name exists without `poc=true`, setup stops with an error rather than reusing or modifying it.

### D-007 Thresholds are only defaulted when missing
On rerun, setup writes `thr_*` attributes only if they are absent. Thresholds a customer edited are not reset.

### D-008 `setup-result.json` holds IDs only
It contains no credentials. The simulator reads access tokens from ThingsBoard at start-up.

### D-009 SQLite seeding moves to Phase 2 — SUPERSEDED by D-010
*There is no SQLite and no service; all state lives in ThingsBoard attributes.*

Spec 4.1 step 8 seeds SQLite during setup. The service schema doesn't exist until Phase 2, so the service will seed itself on first start from `setup-result.json` and `model.ts`.

### D-010 No external service: everything runs as ThingsBoard widgets (user decision, 26 Sep 2026)
The build instructions describe a Node config service plus a React app. The user asked for no service outside ThingsBoard. So:

- The Dashboard Builder, the machine dashboard renderer and a stand-in app listing are **three custom ThingsBoard widgets** (`tenant.imex_dbb_launcher`, `imex_dbb_renderer`, `imex_dbb_listing`) in the bundle "iMEX Self-Service (POC)".
- They are plain TypeScript + DOM + SVG (no framework), bundled by esbuild into one IIFE (`widgets/dist/imex-dbb.js`, about 190 KB) that is embedded in each widget type's controller script.
- The widgets call the ThingsBoard REST API **with the logged-in user's own JWT**. No tenant credentials exist anywhere in the widgets.
- App users are ordinary ThingsBoard **customer users**. Their scope and role come from their existing user attributes (D-011).

### D-011 Scope and role come from the existing user attributes
Matches the production app's user attributes (screenshots from the user, 26 Sep 2026):

- `selectedNodes`: a JSON list of `{entityId, name, ...}`. `entityId` may be a string or `{id, entityType}`, and the name is used as a fallback. The user's scope is these nodes plus everything below them via `Contains` relations.
- `Role`: `Admin` (also `Customer Admin`, `Administrator`, or the attribute `dbbAdmin=true`) may apply a dashboard to several machines, a location or the whole customer. Any other role may only change their own view or the one machine they are editing, and only if that machine is in scope.
- "Customer-wide" is only offered to admins whose scope nodes are top-level (they have no parent asset). A site-scoped admin gets "all machines under a location" instead.
- **Superseded by D-050.** Scope = the `imexAccess` grants (`selectedNodes` only while it is absent), resolved by the shared access core. What a user may do = the role: `imexRole` in the customer's `imexRoles`, with the legacy `Role` / `dbbAdmin` mapping only without it. "Customer-wide" needs `coversAll` (every top an 'all' grant).

### D-012 Security model in CE, and what it does not protect
Checked live on demo.thingsboard.io with a real customer user:

| Customer user can | Result |
|---|---|
| Read telemetry and attributes of every device and asset assigned to the customer | yes (so scope is **UI-enforced only**) |
| Write SERVER/SHARED attributes on those devices and assets, and on their own user | yes |
| Write customer attributes | no (403) |
| Create assets or dashboards | no (403) |
| Read or write other users' attributes | no (403) |

Consequences:

- Dashboards are stored as attributes on one **DashboardStore asset per customer**, which is assigned to the customer (customers can't write customer attributes).
- Admin-only actions (apply to many machines) are **enforced in the widget only**. A user with the browser console and REST knowledge could write `dbb_assign` on any device of their customer. This is the same trust boundary as the existing app: CE has no per-user entity permissions. PE's role-based permissions or a rule-chain validator would close it. Out of scope for the POC; call it out before production.
- Every save and apply writes an audit entry (`dbb_audit` timeseries on the store asset: who, what, when, affected machines).
- **D-050:** the same holds for the new access (`imexAccess`) and role (`imexRole`, `imexRoles`) attributes. The Builder, the app and the services apply them; ThingsBoard CE does not.

### D-013 Storage model
| Where | Key | Content |
|---|---|---|
| Store asset | `dbb_d_<id>` | dashboard JSON (versioned; optimistic concurrency by `version`) |
| Store asset | `dbb_h_<id>` | last 10 versions, for History/restore |
| Store asset | `dbb_assign_customer` | `{profile: {dashboardId, by, at}}` customer-wide defaults |
| Store asset | `dbb_profile_keys` | per profile: key, display name, unit, decimals (the catalogue for the builder and the LLM) |
| Store asset | `dbb_chat_req`, `dbb_chat_resp_<userId>` | chat relay request and responses |
| Asset (site/plant/line) | `dbb_assign` | `{profile: {dashboardId, by, at}}` for all machines of that type below it |
| Device | `dbb_assign` | `{dashboardId, mode: linked\|copy\|customised}` |
| User | `dbb_personal` | `{deviceId: dashboardId}` personal views |

A machine shows the first match of: personal → device → nearest ancestor location → customer-wide → built-in default layout. The renderer header says which one ("From: All Compressor machines") and offers a switcher between all that apply.

### D-014 Chat goes through a rule chain, not the browser
*Provider choice and key location changed in D-021: the key is now on the tenant-owned asset DBB-LLM-CONFIG, and Claude, OpenAI and Gemini are supported.*

The browser can't hold the Anthropic API key safely, and there is no service. So:

1. The builder writes `dbb_chat_req` (catalogue, masked entity names, conversation) to the store asset.
2. Rule chain **"DBB Chat relay (POC)"** (default chain of the DashboardStore asset profile) filters that update, builds the Messages API request, calls `https://api.anthropic.com/v1/messages` with the key held in the **"Call LLM" REST node header** `x-api-key`, and writes `dbb_chat_resp_<userId>` back.
3. The widget polls that attribute for up to 30 s.

- The model returns operations through one tool (`dashboard_ops`). They are validated with Zod, retried once with the validation errors, then auto-laid-out. The user sees a summary and can undo.
- Entity names are replaced by aliases (D1, N1…). Machines outside the user's scope are sent as `OUTSIDE_ACCESS` and can't be referenced.
- Limit: 30 chat requests per user per hour (browser-side).
- The API key is **not set by the agent**. Paste it into the "Call LLM" node (Rule chains → DBB Chat relay (POC) → Call LLM → Headers → `x-api-key`). Until then chat answers "The LLM API key … is missing or invalid."

### D-015 Non-admins can't overwrite a shared dashboard
If a non-admin edits a dashboard that is linked to more than one machine, or that comes from a location/customer assignment, Save offers **Save as copy** instead. The copy can then be applied to "only me" or to the one machine being edited.

### D-016 Deployment into ThingsBoard
`widgets/deploy/deploy-browser.js` defines `DBB_DEPLOY()` for a tenant-admin page. It idempotently creates or updates the rule chain (keeping an existing API key), the DashboardStore profile and store asset, the widget bundle and the 3 widget types, and the stand-in dashboard "iMEX App (POC)", and it sets that as the home dashboard of the listed users. Teardown (`scripts/lib/teardown.ts`) now also removes these.

### D-017 Scope alignment, 27 Sep 2026 (user decision): admin-only builder, view-only users
- **Navigation of the stand-in app:** Map page (title + button, placeholder for a real map) → Machines listing (hierarchy tree + machine cards) → machine page. The navbar has Map and Machines links and a breadcrumb.
- **Dashboard Builder button:** only users with `Role` = Admin see it (`adminOnly` setting, on by default). The builder also refuses to open for non-admins. Both checks are UI-level (D-012).
- **Everyone else views only:** no Edit, no source chip, no switcher, no personal views, no Customise/Reset/Thresholds.
- **Save → apply:** after saving, the admin is asked "Only <this machine>" or "All <type> machines" (customer-wide when the admin's scope is the whole customer, otherwise every machine of that type in their scope), or "Don't apply now".
- **"Saved as a state"** means the per-machine layout stored in attributes and shown in the app's single `machine` state. Real ThingsBoard dashboard states can't be written by customer users (403), and writing them from a rule chain would need tenant credentials.
- Personal views (D-013's `dbb_personal`) are still resolved if present, but nothing in the UI creates them any more.
- **D-050:** "Admin" here is now the role's actions: `dashboards.build` (the button, the builder, the machine page's edit items), `dashboards.applyMany` ("All <type> machines") and `dashboards.deleteAny`. The `adminOnly` setting is a no-op. Customer-wide needs `coversAll`.

### D-018 Three dashboard states, 27 Sep 2026 (user decision)
- The dashboard "iMEX App (POC)" has three real ThingsBoard states: `default` = **Map page** (site cards for Pune and Richmond, plus one button to the listing), `listing` = **Listing page** (clickable hierarchy on the left, machine cards in the centre), and `machine` = **Machine page** (the per-machine dashboard).
- Clicking a site on the Map page opens the Listing page with that site selected. Clicking a machine in the tree or on a card opens the Machine page.
- The navbar shows the current state's name. The navbar widget isn't notified of state changes, so it reads the `state` URL parameter every 500 ms.
- Tenant-admin mode: when a tenant admin opens the dashboard, the widgets use the `customerId` setting and treat the customer's top-level assets as roots, with `isAdmin = true`. This lets the owner view and edit without a customer login. It is UI-only, like D-012.

### D-019 Richer UI, rules, rich text, themes and templates, 27 Sep 2026 (user request)
- **Widgets (19 types):** value, KPI (sparkline + % change), gauge (rule zones), progress/tank, status pill, multi-value, summary (min/avg/max/now), line, area (stackable, smooth), bar (per hour/day or by machine), donut (time-in-state or share by machine), state timeline, heatmap (hour x day), table (rule-coloured cells), alarms, and the content widgets text, image, link/button and embed. Content widgets need no data source. Max 40 per dashboard.
- **Value-based colours ("colour rules"):** per widget, first match wins, optionally scoped to one key. The editor switches on the property type: numbers get >, >=, <, <=, between, =, != with a value box; on/off properties get an "is on / is off" dropdown; text gets equals/contains. Presets: traffic light, running/stopped. Rules can colour the card background + accent bar, the accent only, the value or the icon; they draw gauge zones and chart threshold lines, and colour table cells and status pills. Legacy bands/statusMap are converted automatically.
- **Rich text:** WYSIWYG editor (bold, italic, underline, strike, headings, lists, quote, link, font, size, colour, highlight, alignment) plus `{{key}}` placeholders filled with live values. Output is sanitised with a whitelist (tags, style properties, http(s)/mailto links only) both in the editor and when saved, including chat-generated settings.
- **Per-widget style:** icon (24), title font/size/weight/colour/alignment or hidden, card background or gradient, border, accent bar, radius, shadow, padding, value font/size/colour, description tooltip (ⓘ) and footer. "Copy style to all" and Reset.
- **Dashboard themes:** presets light, dark, slate, ocean, sand; accent, font (6 Google Fonts), background colour or https image, card colour, radius, shadow, density, title alignment. Stored in `Dashboard.theme` (optional, so old saves still load).
- **Templates gallery:** Machine overview, Energy, Alarms & health, Compare machines, Executive (dark). Templates pick keys from the machine's actual properties.
- **Builder:** grouped searchable palette, duplicate/delete on the selected card, Settings / Style / Colours / Chat tabs, Dashboard tab (theme) when nothing is selected.
- **Pages restyled:** gradient navbar with state chip and avatar, hero + stat tiles on the Map page, cards with status stripe on the Listing page.
- Link widgets can open another app page (Map/Listing/Machine) or a website; they're inert while editing.
- Image upload is capped at 150 KB and stored inline as a data URI (schema allows data:image URIs up to 210k characters; web addresses stay capped at 2000). Larger images should use an https address.
- Line/area charts break the line only when the gap is more than max(3x the median sample step, 15 min).

### D-020 Edit menu, alignment, time range, limits, property/widget rules, 27 Sep 2026 (user request)
- **Edit controls moved off the page.** The machine page shows only breadcrumb, machine name, status and a time-range chip. For admins, the navbar shows one edit (pencil) icon; its menu lists *Edit this dashboard*, *Customise for this machine*, *Reset to shared dashboard*, *Alarm thresholds*, *Show dashboard* (switcher, replaces the old dropdown and "From:" chip, which is now the menu subtitle) and *Dashboard Builder*. The renderer publishes its actions on `window.__imexDbbActions` plus an `imex-dbb:actions` event, because each ThingsBoard widget type has its own copy of the library. The menu is appended to `<body>` so the navbar cell doesn't clip it. Still UI-only (D-012).
- **Alignment:** `style.align` (left/centre/right) and new `style.valign` (top/middle/bottom) for value, KPI, level bar, min/avg/max, multi-value (horizontal only) and status; new `style.titlePos` (above/below) for every widget. Style tab → Layout.
- **Time range:** `realtime` or historic `1h`/`2h`/`4h`/`8h`. Realtime = latest values refreshed every 10 s; time-based widgets (charts, KPI trend, min/avg/max, donut, timeline, heatmap, alarms) use a rolling last hour. Historic = fixed window ending now, refreshed every 60 s. Longer stored ranges are read as `8h` (Zod preprocess), so existing saves keep loading; nothing in the store was rewritten. Per-widget overrides take the same values.
- **Knock-on changes from the 8 h cap:** the heatmap is now *machines × time* (5–20 min buckets) instead of hour × day, and bar charts group per 15 min / per hour / by machine (per day is gone; stored `day` draws per hour). The Energy template now uses 8 h.
- **Limits:** 10 widgets per page, 4 properties per widget, 4 machines in a "specific machines" binding, 8 lines per chart (machines × properties; the chart says how many were not drawn). The schema still parses the old limits (40 / 10) so older dashboards open; `checkDashboard` enforces the new ones on save and on chat output. The palette greys out when the page is full.
- **Property kind vs widget type** (`core/compat.ts`, plain rules): kinds are number, on/off, text, coded state (a number with named `states`). Gauge, KPI, level bar, min/avg/max, line, area, bar and heatmap need a number (or coded); status and state timeline need on/off, text or coded; donut needs states for "time in each state" and a number for "share by machine"; value, multi-value and table take anything. The builder greys out unsuitable properties (with the reason on hover), widget types for which the source has no suitable property, and palette tiles for which the machine type has none. Changing a widget's type swaps to a suitable property. Chat gets the kinds in its catalogue and its output is rejected with the reason (the relay retries once). The renderer shows the reason instead of a broken chart for any old mismatch.
- **Checked on the demo before deploying:** all 4 stored dashboards already fit (≤10 widgets, 1 property each, no mismatches). They were saved as 24 h and now read as "Last 8 h".
- **Widget-wise build output:** `widgets/dist/widget-types/imex_dbb_{launcher,renderer,listing}.json` are importable ThingsBoard widget types (library + glue + settings form), generated by `build.mjs` from `widgets/widget-types.mjs`.

### D-021 Multi-provider chat, key on a tenant-owned asset, live values over WebSocket, 27 Sep 2026 (user request)
- **Provider from the key.** The relay accepts a Claude (`sk-ant-…`), OpenAI (other `sk-…`) or Gemini (`AIza…` or the newer `AQ.…`) key and picks the provider from its format. Chain: *Is chat request* → *Read LLM settings* → *Build LLM request* → *Pick provider* (switch) → *Call Claude* / *Call OpenAI* / *Call Gemini* (one REST node each, so each sends only its own auth header) → *Parse LLM reply* / *Error reply* → *Save reply attribute*. The browser sends the tool in all three formats; Gemini gets a reduced schema (no type arrays; free-form objects as JSON strings, parsed back in `normaliseToolInput`). OpenAI's tool arguments come back as a JSON string (`toolInputJson`), parsed in the widget. Models per provider: `dbb_llm_model_{anthropic,openai,gemini}`; defaults `claude-sonnet-5`, `chat-latest`, `gemini-flash-latest` (set a pinned model for production). All four scripts were run through ThingsBoard's own TBEL engine (`/api/ruleChain/testScript`) with sample requests and replies for each provider and each error case. Then end to end on the demo through the deployed chain with deliberately invalid keys: no key → "No LLM API key is set"; `sk-ant-…` → Claude endpoint, 401 → "anthropic API key … invalid"; `sk-proj-…` → OpenAI endpoint, 401; `AIza…` → Gemini endpoint, 400 (read from `error_body`) → "gemini API key … invalid". So routing, header substitution from the config asset and error mapping work; a successful answer still needs a real key.
- **First real call (27 Sep):** Gemini key in the newer AI Studio format `AQ.…` (detection extended; it works with the `x-goog-api-key` header). A full builder request (system prompt, catalogue, Gemini tool schema, 2,424 prompt tokens) returned in 4.9 s with 3 valid ops (gauge, 4 h line chart, status card) that passed `normaliseToolInput` + `applyOps` with no warnings; Gemini sent `settings` as JSON strings, parsed back as designed.
- **Verified:** a customer user (Pune viewer token) gets 403 on the DBB-LLM-CONFIG asset and its attributes, and 200 on the store asset's attributes.
- **Key storage.** The user asked for the keys on an org-level asset. They are on **`DBB-LLM-CONFIG`, a tenant-owned asset never assigned to a customer** (attribute `dbb_llm_api_key`), read server-side through the relation `UsesLlmConfig` from each DashboardStore asset. Not on the store, a site or the org root asset: those are assigned to the customer, and every customer user can read their attributes through the REST API (D-012). The deploy script refuses to continue if the config asset is customer-assigned, writes defaults only when missing, and moves a key found in the old *Call LLM* node there.
- **Live values.** `core/live.ts` keeps one WebSocket per page (`/api/ws`, auth command + `TIMESERIES` `LATEST_TELEMETRY` per device; legacy `/api/ws/plugins/telemetry` as fallback). `api.latest` reads its cache; `api.series` appends pushed points to a REST window (AVG/raw, windows ending now; re-fetched every 5 min); other window queries are cached 60 s, alarms 15 s. Redraw on push (≤ every 2 s) plus every 60 s. If the socket is down, REST polling exactly as in D-020. Protocol checked on the demo: first reply ~1 s, pushed update ~0.1 s after a telemetry save, unsubscribe works. First page load was unchanged here (35 REST calls measured); D-022 reduced it. **Measured on the demo** (deployed build, RIC-COMP-01 machine page, 74 s): 2 REST calls (alarm refreshes) and live value changes by push; the pre-D-021 code makes about 70 calls in that time.
- **Why not `ctx.subscriptionApi`:** it is tied to one widget's datasources; our widgets build their bindings at runtime from saved layouts and share data across widget types. The raw socket is the same endpoint ThingsBoard's own widgets use.

### D-022 First page load in a fixed number of calls; stale-page chat fix, 28 Sep 2026 (user request)
- **Problem.** First load cost 35–50 REST calls and grew with the customer's tree (one relations call per asset, twice: the navbar and the machine widget each loaded the user context, because every widget type has its own copy of the library). Opening a machine walked up the hierarchy one call per level. The Map and Listing pages cost about 4 calls per machine (latest runStatus, active alarms, key list + latest values).
- **Changes.**
  - **One user context per page:** `entries/common.ts` keeps it on `window.__imexDbbCtx` (same build + same logged-in user from the JWT + same `customerId` setting), so the launcher, renderer and listing share it. `force` reloads it for all.
  - **Hierarchy in constant calls:** `core/scope.ts` uses one `POST /api/relations` per root in each direction (whole subtree below; ancestors above) and one Entity Data Query per entity type (`POST /api/entitiesQuery/find`, entityList filter) for names, labels, profiles and `dbb_assign`. A customer user with one scope root: 8 calls in 4 rounds (was about 10 + 1 per asset, twice).
  - **Assignment snapshot:** the context carries `assign` (`dbb_assign` of every node in scope and above the roots, the user's `dbb_personal`, `dbb_assign_customer`, the store's `dbb_assign_rev`). `store.resolveForDevice` builds the candidates from it and does ONE store read (the dashboards + `dbb_assign_rev`). Every assignment write (apply, customise, reset, clear personal, delete) changes `dbb_assign_rev` and marks the snapshot stale, so this page and every other open page reload it (3 calls) on the next resolve. Machines outside the snapshot still use the old walk. `deleteDashboard` uses the snapshot instead of one read per node.
  - **Map / Listing:** `api.latestMany` (live cache, else ONE Entity Data Query with the catalogue keys + runStatus of all machines) and `api.activeAlarmCounts` (ONE `POST /api/alarmsQuery/find`). Online/offline now uses the catalogue keys + runStatus instead of listing every key per machine. The standalone-dashboard list is read on (re)load, not on every live redraw.
  - **Machine page header:** the status pill no longer holds up the widgets (drawn after the grid starts) and reads the catalogue keys through the live cache (no key listing).
  - **Socket grace:** `api.latest` waits up to 1.5 s (`LIVE_WAIT_MS`) for the WebSocket subscription on a cold page instead of making a REST call right away (`Live.waitReady`).
- **Measured on the demo** (tenant admin with the widget setting `customerId`, 4 machines, same harness and same data before and after, simulator traffic excluded): machine page 49 → **17**, Map page 44 → **14**, Listing page 46 → **15**. 4 of the remaining calls are tenant-admin-only (finding the customer's top assets); a customer user saves those. The number no longer grows with the size of the tree; it grows only with the number of widgets that need history (charts, alarm lists). Unit test (`widgets/test/load.test.ts`): 8 calls for the user context with 4 or 304 machines; 1 call to resolve a machine right after load; 5 after another page changed an assignment, then 1 again.
- **Not verified as a customer user:** customer-user tokens can't be obtained from this session. ThingsBoard applies the same customer scoping to `/api/relations`, `/api/entitiesQuery/find` and `/api/alarmsQuery/find` as to the single-entity endpoints; check once as the Pune viewer (`selectedNodes` = Pune) that the Map page shows only Pune.
- **Chat bug found (same day).** The admin's open Chrome tab still ran the builder code from before D-021 (ThingsBoard keeps widget code until the page is reloaded). That code sends no Gemini tool block, so *Build LLM request* failed in TBEL; *Error reply* then wrote a reply without `reqId` (taken from metadata that the failed node never set), so the builder ignored it and showed "did not answer within 30 seconds". Fixed: *Build LLM request* answers `OLD_CLIENT` ("This page is running an older version of the Dashboard Builder. Reload the page (Ctrl+F5)") and *Error reply* takes `reqId`/`userId` from the request itself (tested in TBEL and live: answer in 1.6 s). DBB_DEPLOY now writes the build id to the store attribute `dbb_lib_version`; a page running another build shows "Reload the page" in the builder's banner.
- **Chat re-tested** after the fix, in the real builder with no machine selected: "Overview of Richmond" → Gemini answered in 11 s with 8 valid widgets (two run-status cards, discharge pressure gauge, power and dew point KPIs with 1 h comparison, dryer pressure drop, compressor and dryer trend charts). One weakness: it put pressure (bar) and power (kW) on one chart axis.

### D-023 Builder polish and full E2E test, 28 Sep 2026 (user request)
- **No flicker on updates.** Every refresh replayed a fade-in on each card (`.dbb-card-b>*{animation}`), and image / embedded-page widgets were rebuilt on every refresh (the iframe reloaded every 10 s). The fade now plays on the first draw only (`dbb-first` class, removed after 400 ms), and static content is only replaced when it changes (`setStatic` in render/widgets.ts).
- **Inter font.** The builder (top bar, palette, panels, dialogs), the navbar and its edit menu use Inter, the standard of the other iMEX pages. The dashboard default font (theme font left empty) is now Inter too (`INTER_STACK` in render/theme.ts); a dashboard that explicitly picked another font (including Roboto) keeps it. The builder canvas now really previews the theme font (before, it always showed the overlay's font).
- **Machine page header is one line:** "ORG › Site", status pill, time range. Machine name and type are no longer shown there (the app navbar shows the selected machine); they are in the crumb's tooltip. About 40 px instead of about 70 px.
- **Machine switch in an app navbar.** The renderer read the machine only from the widget's state controller, and only when ThingsBoard called `onStateChanged`. A navbar that switches the machine by changing the state URL left the page on the old dashboard while the edit menu (which reads the URL) already had the new machine. Fixed: the renderer reads the state URL first (`currentEntity` / `currentParam` in entries/common.ts, same as the navbar), watches it every 500 ms, and ignores results of a load that a newer load has overtaken (`loadSeq`).
- **"No machine (standalone dashboard)"** in the builder's Machine list means the dashboard is not tied to a machine or machine type: its widgets use *Specific machines*, it can't be applied to machines, and it is opened from the Dashboards section of the listing (or a link widget / `dbbDashboardId`).
- **Bugs found by the new E2E test and fixed:** (1) Backspace or Delete while typing in a Text widget's editor deleted the whole widget (the key handler skipped inputs but not contenteditable). (2) In the Colours tab the colour picker's invisible input was 60 px wide and covered the rule's ✕, so a rule could not be removed (it opened the colour picker instead). (3) *Open* (another dashboard or *New blank*) and *Restore* in Version history dropped unsaved changes without asking; they now ask.
- **E2E test:** `npm run test:e2e` (widgets/e2e/builder.e2e.mjs) runs 38 scenarios in Chromium against the fake ThingsBoard of widgets/harness: all 19 widget types (add, render in realtime and historic 8 h, delete), palette search / blocking / 10-widget limit, drag-and-drop, move/resize, duplicate/remove, every data-source mode and the 4-property / 4-machine caps, Style / Colours / Dashboard tabs, text / image / link / embed, templates, preview, save / apply (one machine, all machines, replace confirmation) / versions / restore / save as / conflict / open / delete, unsaved-change prompts, Esc, standalone, chat (ops, highlight, discard, clarification, provider error, corrective retry), and the machine page (one-line header, navbar switch, no flicker, edit menu, viewer). Chat is tested with a stub relay, not a real LLM.

### D-024 Chat: role requests, guard rails, mixed equipment, no blanket failures, 29 Sep 2026 (user request)
User decisions (29 Sep): role / fleet requests on an open machine dashboard **ask each time** where to build; chat **does not answer live-data questions** (it offers a widget instead, no plant data goes to the LLM); mixed equipment stays **one widget per machine type or shared properties** (no per-machine properties in one widget).
- **Why "I couldn't build that" happened.** Replaying real answers showed three causes: (1) models (Gemini flash-lite in particular) often add a widget and then set its data source with `updateWidget W<n>` using the alias the new widget would get, which the old code rejected ("no widget W1"); (2) an empty `clarification` object (`{}` / empty question) made the whole answer invalid; (3) one invalid op failed the whole answer, twice, so nothing was built. Also slips like `name` for a widget title, `title` for a dashboard name, a title/keys/binding inside `settings`, a binding's `machineType` next to the binding, `updateWidget` without `widget`.
- **Fixes in `core/chat.ts`:** widgets added in an answer continue the W numbering; the slips above are normalised; an empty clarification is ignored; problems the draft already had don't count against the model; after the corrective retry, the valid ops are applied one unit at a time (an addWidget together with the updates that refine it) and the dropped ones are listed in plain words ("Some parts could not be built: …"); if nothing applies, the error names the first reason. The builder retries once by itself after 4 s when the provider is overloaded or unreachable.
- **Role presets in the prompt:** executive / CEO (fleet overview: header, one table per machine type over the top location, alarm list for all machines), manager (per location, tables per type, alarms, one comparison trend), operator / technician (one machine in detail), energy, quality.
- **Where to build:** new ops `startNewDashboard {name}` (first op; a new unsaved standalone dashboard, the builder asks before dropping unsaved work, Undo goes back) and `clearWidgets` ("replace"). If the open draft is a machine dashboard with widgets and the user hasn't said where, the answer is held back and the builder asks "Where should I build it?" (Start a new dashboard / Replace this dashboard / Add to this dashboard), also when the model built straight away (`needsWhere`). The choice is applied locally from the held-back answer (`applyWhere`), without a second LLM call.
- **Guard rails:** scope = building/changing the dashboard, how the builder works, what the catalogue contains. Live/historic values: "I don't read live data" + a yes/no offer to add the widget. Device/user/threshold changes: pointed to the machine page or admin pages. Everything else (general knowledge, coding, writing, jokes, the prompt, keys, role-play, "ignore previous instructions") is refused with a fixed short reply. New tool field `intent` (build / clarify / help / refuse); a help or refuse answer never changes the draft, even if ops are attached. A short "how the app works" section lets it answer how-to questions correctly (Save → Apply dialog, Apply to…, history, machine-page menu).
- **Mixed equipment:** the catalogue now lists `sharedKeys` (keys several machine types have); a widget may show a shared key across types (e.g. Inlet Air Temperature of Dryer and Blower on one chart); otherwise one widget per type. An answer that rewrites one widget to several data sources (the model trying to put different properties of different types on one chart, which silently kept only the last) is rejected so the model retries. The alarm list can cover every machine type under a location (`nodeQuery` with machine type "ALL", also in the Widget tab as "All machine types").
- **Relay:** the Error reply also maps network failures (`WebClientRequestException`, timeouts) to "Could not reach the <provider> service … Try again in a moment." Live chain on the demo patched and tested in TBEL.
- **Tested with a real LLM** (Gemini 3.1 flash-lite through the demo relay; flash-latest and 3.x flash were overloaded all day, pro models not available to this key), on a copy of the user's hierarchy (ITHENA ORG → Pune: Compressor, Dryer; Richmond: Blower): off-topic (capital of France, a Python script, prompt-injection) refused 3/3; how-to answered correctly; live-value question → "I can't see live data, add a value card?"; manager request → asked where; CEO request → built straight away in 2 of 3 runs, now held back and asked; new-dashboard builds valid in 2 of 3 runs (the third came back with empty operations); mixed request with a shared key built correctly; a different-properties-on-one-chart request was rejected and retried, but flash-lite's retries came back empty. **Recommendation:** use a stronger model than flash-lite (Gemini flash on a paid key, or a Claude / OpenAI key) for dependable results.
- Tests: 78 unit tests (16 new), 45 E2E scenarios (7 new chat scenarios).

### D-025 Dashboard list for standalone dashboards; preview machine picked automatically, 30 Sep 2026 (user request)
- **Problem:** standalone dashboards (not tied to one machine) could only be reached from the listing widget's Dashboards section, which the iMEX app does not use, so there was no way to open them. A dashboard built by chat with "This machine" widgets while the builder had "No machine" selected showed only "Open this dashboard for a machine to see data".
- **Dashboard list** (user decisions 30 Sep: in the pencil menu, for everyone; a click opens it on the page): the navbar menu has "Dashboard list" for every user. Users who can't edit see a list icon (tooltip "Dashboards") instead of the pencil, with only that item; editors keep the edit items and the Dashboard Builder. The list is a centred dialog with the standalone dashboards the user may see (shared + own private), search by name or owner, 8 per page. A row opens the dashboard full-page in the state that holds the machine-dashboard widget (settings.machineState, else the state the renderer last ran in on this ThingsBoard dashboard, remembered in localStorage, else 'machine'), via the state param `dbbDashboardId`. Editors also get Edit (opens the builder). Setting `dashboardList` (default true) on the navbar widget; false restores the admin-only icon.
- **Preview machine:** when the draft has "This machine" widgets and no machine is selected (chat, templates, type changes), the builder picks the first in-scope machine of the draft's type for the preview and says so ("Previewing with …"); the user can pick another at the top.
- Tests: 49 E2E scenarios (4 new).

### D-026 Dashboard Overview state; Dashboard list redesign; design pass for chat-built dashboards, 30 Sep 2026 (user request)
- **Dashboard Overview state.** Standalone dashboards (not tied to one machine) now open in their own state, `dashboard_overview` ("Dashboard Overview"), instead of the machine state. Machine dashboards are unchanged. The navbar setting `overviewState` (default `dashboard_overview`) names it; if the ThingsBoard dashboard has no such state, the list falls back to the machine state as before (and logs a console warning). On that state the navbar's menu keeps all three items: *Edit this dashboard* (opens the shown dashboard in the builder), *Dashboard list*, *Dashboard Builder* (opens the builder on the shown dashboard, not a blank draft). The renderer only remembers the machine state, so the fallback can't pick the overview state. The state must contain the machine-dashboard (renderer) widget; deploy-browser.js creates it.
- **Dashboard list redesign.** Self-contained scoped styles (no reliance on ThingsBoard/Material CSS, which gave unstyled buttons and stray markers): header with icon, title, subtitle and close; search with highlighted matches; sort by name / recently updated; rows with a coloured initials avatar, name, Private badge, widget count, owner, "Updated x ago", Edit and Open buttons; numbered pager and "Showing 1–8 of 11"; empty states; keyboard (Esc, Enter, arrows).
- **Design pass for chat-built dashboards** (core/design.ts). Models pick sensible widgets but lay them out poorly (a one-row text header that cut off its heading, one-machine tables four rows tall stacked on the left, half the page empty) and leave everything grey. Now, deterministically after the model's ops: every table chat adds is sized to its rows (header + one line per machine) and text is at least 2 rows. For a **fresh** dashboard (new, replaced, or built on an empty draft; never when adding to an existing one): ocean theme if none; the short header becomes a gradient banner with the name, machine and location count and live date/time (a banner is created on fleet dashboards without one); Running/Stopped status cards per machine for fleet dashboards without cards (≤ 8 machines, within the 10-widget limit); per machine type an accent bar, icon and icon colour; Running/Stopped colours on run-state columns; KPI sparklines; rows without gaps (banner, cards split evenly, wide charts, bar/donut in pairs, tables in pairs with an odd table next to the alarm list, alarms). Nothing the model styled explicitly is overwritten; if the polished result would fail the dashboard checks, the unpolished one is kept. The executive preset in the prompt now asks for 2–4 headline KPI cards as well.
- Tests: 81 unit tests (3 new), 51 E2E scenarios (navbar/list tests rewritten, 1 new CEO-layout test with screenshot).

### D-027 Builder "Open dashboard" dialog redesign, 30 Sep 2026 (user request)
- The builder's *Open* dialog looked cramped and did not use Inter: it was a plain `<table>`, and ThingsBoard's own table styles overrode our font and size inside the app. It is now built from divs in a CSS grid (`.dbb-od`), with Inter set on every element, so the host page's styles can't change it.
- Wider (up to 1040 px, was 820 px); "+ New blank dashboard" moved to the right, with the count of saved dashboards on the left; 24 px between columns and 18 px row padding; header row sticky; machine type as a pill (standalone in purple); widget count right-aligned (centred since D-044); shorter dates ("Sep 30, 2026, 6:12 PM"); rows keyboard-focusable (Enter opens). `modal()` takes an optional box class (`wide`).
- The navbar's *Dashboard list* was already redesigned in D-026 (not yet deployed on iserv-demov2 at the time of the screenshot).
- Tests: the Open-dialog E2E scenario also checks width, Inter on every element, button position and column spacing, and saves a screenshot.

### D-028 Security and performance review, 30 Sep 2026 (user request: no loopholes, 20–25 users, 30–40 machines, 5 tabs)
A full read-only security review of widgets/src and the chat relay, then fixes, then a worst-case load test.

**Security: found and fixed**
- **Stored XSS (high).** Any customer user can write the store attributes directly (known limitation D-012), so every stored string is untrusted. Four paths could run script in another user's browser (including an admin's) and read the ThingsBoard token:
  1. Legacy colour fields `bands[].color` and `statusMap[].color` were plain strings and went into HTML and SVG. They now must be plain colours; an older document with a bad value loads with grey instead of failing (`LegacyColor`). Every rule colour is also checked again when drawn (`cssColor`, `isColor` in render/rules.ts).
  2. Dashboard, widget, device and node ids were free strings and went into HTML attributes (Listing page, Open dialog, builder editors). They are now restricted to letters, digits, `_` and `-` (`Id` in schema.ts) and escaped where used. A dashboard is only listed if its attribute key matches its id.
  3. Version history entries (`dbb_h_<id>`) were used without validation. They are now validated like dashboards.
  4. Chat answers can set the same fields, so the same checks cover the LLM and a forged chat reply.
- **CSS injection (medium).** `titleFont`, `valueFont` and the theme font accepted any text, which went into a style attribute; a newline could add any CSS (full-page overlay, tracking image). Font names are now letters, digits and spaces only, both in the schema and in `fontStack()`.
- **Chat relay (medium).**
  - The reply now goes to the user ThingsBoard reports as the writer (`metadata.userId`), not to an id from the request. A mismatch is refused.
  - The relay only forwards the builder's own tool (`dashboard_ops`) with a fixed tool choice, and refuses oversized requests (system prompt or a message over 60,000 characters, more than 24 messages), so it can't be used as a general LLM proxy on the tenant's key.
  - Tested with ThingsBoard's TBEL test endpoint on the demo (Claude / OpenAI / Gemini bodies, mismatch, bad tool, too big). **Not yet deployed to the live relay.** If ThingsBoard does not put `userId` in the metadata, the relay falls back to the request's id (same as before).
- **Low.**
  - An entity such as `&#x110000;` crashed the rich-text sanitizer and blanked the page; it now decodes to �.
  - The sanitizer is now linear on input with many `<`, and caches its results.
  - `{{placeholders}}` are no longer filled inside HTML attributes.
  - Pages from the ThingsBoard server itself are not framed by the embed widget (the sandbox would not protect them).
  - A telemetry key in one URL is now encoded.
- **Remaining, accepted:**
  - D-012: store attributes are writable by customer users. They can still spoil or delete dashboards, but can no longer run script.
  - Chat requests and replies on the store asset are readable by all customer users of that customer.
  - No server-side chat rate limit: the builder limits each user to 30 requests per hour in the browser. Set a spending limit on the provider key.
  - The legacy WebSocket fallback puts the token in the URL (only used on ThingsBoard versions before 3.6).
- Regression test: E2E "stored XSS" seeds hostile documents (script in every stored string, bad colours, CSS in fonts, bad ids, bad history, a same-origin embed) and checks that nothing runs in the builder (Open dialog, every widget editor, history) or on the machine page. It fails on the D-027 code.

**Performance: measured and improved**
- **Worst-case load test:** `node widgets/e2e/bench.mjs [tabs] [seconds]` (harness `?bench=1`).
  - Setup: 40 machines, a 10-widget dashboard where every widget shows its maximum (4 machines × up to 4 properties, 40 machines on the page), and a fake WebSocket pushing a new value for every subscribed key of every machine every second. The same dashboard is open in 5 tabs, all visible (worse than a real browser, which pauses hidden tabs).
  - Result per tab over 60 s:
    - 5.5–6.7 % main-thread busy;
    - no long task (> 50 ms) after the first load;
    - the first load's longest task is 230–340 ms;
    - heap about 18 MB and flat;
    - no DOM growth;
    - 16 REST calls per minute (heatmap, bar, timeline and aggregate widgets re-read at most every 60 s; everything else comes over the WebSocket).
- **Changes:**
  - Identical GETs in flight are shared (`api.get`).
  - A widget never runs two refreshes at once: a refresh requested while one is running runs once afterwards, so a slow server doesn't pile up requests.
  - Live history is trimmed in batches.
  - A tab that becomes visible again redraws at once (hidden tabs skip redraws).
- **Server estimate for 25 users with 2 tabs each (50 tabs), worst-case dashboards:** 50 WebSocket sessions, at most 40 subscriptions each, and about 800 REST calls per minute (about 13/s). Dashboards of value cards, gauges, tables and charts use almost no REST in steady state. The same dashboard in 5 tabs costs 5×; sharing one connection across tabs (BroadcastChannel) is possible later if needed.
- Tests: 85 unit tests (4 new), 52 E2E scenarios (1 new), plus the load test.

### D-029 Content-fitting chat widgets, New dashboard, chat layout control, start screen, 1 Oct 2026 (user request)
- **Nothing cut off.**
  - Problem: widgets added by chat used fixed default sizes, so tables with many machines, multi-value cards with 4 properties, long text and chart legends were cut off until the user dragged them bigger.
  - Two layers fix it:
    1. `sizeWidget` (core/design.ts) sizes every widget chat adds or changes from its content: tables by machines, multi-value cards by properties, timelines and heatmaps by machines, line/area charts by legend lines, text by length, minimums for gauges, bars, donuts and alarm lists. Lists are sized exactly; other types only grow.
    2. After drawing, the builder measures each new or changed card and grows any whose content still overflows, in height and if needed width, moving the widgets below down (`Builder.fitToContent`). This is part of the same undo step.
- **New dashboard.**
  - There is a **New** button in the builder's top bar, a **New dashboard** item in the navbar's pencil menu (editors), and "+ New dashboard" in the Open dialog and on the start screen.
  - The dialog asks for a name and what the dashboard is for:
    - **One machine type:** shown on the machine page and reused by every machine of that type. The preview uses the open machine if it has that type, else the first one.
    - **Overview:** several machines or locations, not tied to one machine; opens from the Dashboard list.
  - It asks before dropping unsaved changes, and nothing is saved until Save.
- **Chat can arrange the page.**
  - The draft sent to the model now includes each widget's position and size: x is a column (0–11), y a row, w a width (1–12), h a height in rows of 74 px.
  - `addWidget` and `updateWidget` accept x/y/w/h. Values sent as strings are converted, and out-of-range values are clamped. Moved widgets keep their spot and the others move down (`resolveCollisions`).
  - New op `arrangeLayout` tidies the whole page: rows without gaps, cards side by side, lists as tall as their rows (`layoutPass`, the layout step of the D-026 design pass). Afterwards every widget is fitted to its content.
  - The prompt explains the grid with examples: full width, halves, three or four in a row, to the top, swap.
  - New widgets are still placed automatically unless the user asks for a position.
- **What the builder opens on** (`launcher.open`):
  - **Machine page:** that machine, and the dashboard it shows now (personal → machine → location → customer-wide; a blank draft for its type if it only shows the default layout).
  - **Dashboard Overview state:** the overview dashboard shown there.
  - **Any other page** (Map, Listing, …): a start screen with "What would you like to do?", **+ New dashboard**, **Open a dashboard**, chat, and the 5 most recently updated dashboards (one click opens one).
  - **Navbar → New dashboard:** the builder plus the New dashboard dialog.
- **Nothing from an earlier visit.**
  - Only one builder can be open: a second menu click, or Back while it is open, brings back the open one instead of stacking a second overlay.
  - Cached data series and REST answers are cleared when the builder opens, so previews load fresh.
  - The user context is reloaded (as before), and each opening starts with empty chat, undo and selection.
  - After re-importing the widget types, pages that were already open keep the old code until reloaded; the builder shows its "reload" banner when the library version differs (D-022).
- Tests: 88 unit tests (3 new), 56 E2E scenarios (4 new): nothing cut off after a chat build, including deliberately undersized widgets (measured in the browser); chat move, resize and tidy; New dashboard (button, dialog, both kinds, navbar item, single builder); start screen with recent dashboards.

### D-030 Dashboard Builder opens below the app navbar, 1 Oct 2026 (user decision)
- User decision (1 Oct): the builder must start below the iMEX navbar, like the pages do. The app dashboard uses a 150-column layout with no margins; grid rows 1–6 are the navbar and the status line, and pages start at row 7. Before this, the builder covered the whole window (position fixed, inset 0, z-index 10000).
- **New navbar widget setting `builderTop`** ("Dashboard Builder starts below"):
  - `auto` (default) measures the bottom of the navbar: the lowest bottom edge of the dashboard widgets in the same band as the navbar widget, plus a thin (≤ 24 px), full-width strip directly under it (the status line). A widget that is narrower or taller, such as the listing page's sort bar or the hierarchy panel, is page content and stays covered.
  - A number (e.g. `64`) sets the offset in px; `0` or `full` gives full screen as before.
  - The offset is measured when the builder opens and again on every window resize, and is ignored if it is more than 40 % of the window.
- **Below the navbar the builder uses z-index 999**, so the app's own menus (Angular Material overlays, z-index 1000), such as the equipment dropdown, open above it.
- **The navbar stays usable, so the builder follows navigation.** It watches the page (state and its parameters, every 500 ms):
  - With no unsaved changes, it closes and the new page shows.
  - With unsaved changes, it asks "You opened another page": **Keep editing** leaves the builder open (save, then close it), **Discard and go** closes it.
  - Reloading or closing the browser tab still asks first (beforeunload).
- The builder opened directly (harness, `IMEX_DBB.open` without a navbar widget) stays full screen.
- Tests: 58 E2E scenarios (2 new): the builder starts at the navbar bottom, the navbar stays clickable, the pencil menu opens over the builder, navigation closes it or asks, Keep editing and Discard both work; the offset is measured correctly in a ThingsBoard-like grid (navbar band + status line, not the page's sort bar or side panel; px and full-screen settings).

### D-031 New dashboard dialog readability; stale builder styles replaced, 1 Oct 2026 (user feedback)
- On iserv-demov2 the "New dashboard" dialog looked crowded: titles, descriptions and the type picker ran together on one line with no spacing. The dialog's styles were not applied. The builder's style element (`dbb-css-builder`) from an earlier build was still on the page, and `ensureCss` kept any existing element with the same id, so new rules from a newer build never arrived until a full reload.
- **Fix 1:** `ensureCss` (render/theme.ts) now replaces the content of an existing style element when it differs. This covers widgets re-imported without a full reload, and another widget type still on an older build.
- **Fix 2:** the dialog is rebuilt with its own self-contained styles (`.dbb-nd-*`, Inter on every element, no reliance on `.dbb-field`):
  - "Name" and "What is it for?" labels above full-width inputs (38 px);
  - two option cards with 14–16 px padding, each with a 14 px semibold title and a 13 px description underneath (line height 1.5);
  - the machine-type picker on its own line inside the first card ("Machine type ▾");
  - the selected card is highlighted in blue;
  - the dialog is 560 px wide.
- Tests: 59 E2E scenarios (1 new). It checks that a stale style element is replaced, that title, description and picker are stacked, the font sizes and padding, and Inter; it saves a screenshot.

### D-032 Modern start screen in the builder, 1 Oct 2026 (user feedback)
- The start screen (builder opened from a page without a machine) looked unstyled on iserv-demov2: centred plain buttons, and recent dashboards as bordered text runs with name and details run together. The D-029 build there had a stale builder stylesheet (fixed by D-031), and the layout itself was minimal.
- New self-contained component (`startScreenHtml()`, `.dbb-st-*` styles with Inter on every element; buttons reset with `all: unset`, then styled with stronger selectors):
  - header "Start a dashboard" with a one-line subtitle;
  - three action tiles with an icon, title and description: **New dashboard** (primary, blue), **Open a dashboard**, **Describe it in chat**;
  - "Recently updated" as a list card. Each row has:
    - a coloured initials avatar;
    - the name on its own line;
    - underneath it, a type tag (machine type in blue, Overview in purple), the widget count and the owner;
    - "Updated x ago" and a chevron on the right.
  - The list has hover and focus states and loading placeholders, and shows "No saved dashboards yet" when empty.
  - A hint underneath: "…or drag widgets from the left onto the page".
- Tests: the start-screen E2E checks the three tiles, the stacked rows, the row height and Inter, and saves a screenshot. 59 E2E.

### D-033 Builder panel, list, dialogs and header polish after the live test, 2 Oct 2026 (user feedback, 10 items)
- **Right panel sections:** the Widget, Style and Dashboard tabs are split into section cards (Widget / 1 Data source / 2 Properties / 3 Options; Title / Layout / Card / Value / Help text; Theme / Background / Cards). A click on a section header collapses or expands it. The state is kept per tab and section title while the page is open, so it survives the redraw after every edit. Built by `sectionize()` in the new `builder/controls.ts`, which wraps each `.dbb-sec` header and the fields after it. Duplicate / Remove, "Copy style to all" and "Reset theme" stay outside the sections (`data-nosec`).
- **Searchable dropdowns instead of radio lists:** properties and specific machines use `picker()` (builder/controls.ts):
  - the closed control shows the choice, or chips with ✕ for several;
  - the list has a search box when there are more than 4 entries; every word must match, so "pune 1" finds "Pune Compressor 1", and machine types match too;
  - custom checkboxes or radio dots (real elements, not `::before`/`::after`);
  - greyed rows give the reason in a tooltip (not suitable for this widget type, or the cap of 4 is reached);
  - "n of 4 selected", Clear and Done.
  - With several choices, ticks apply once, when the list closes (Done, a click outside, Escape or Tab). That gives one undo step and one redraw. A single choice applies at once.
  - The data source is a dropdown ("Show data from") with a one-line explanation under it, and the type / location pickers below it as labelled fields.
- **New dashboard dialog (broken on the customer's app):** the host page CSS put the native radio in its own wide column and added diamond markers before the captions. The dialog now has:
  - no `<label>`, native radio or native select;
  - option cards that are `role="radio"` divs with a span dot (arrow keys and Space/Enter work);
  - the machine type as a picker shown under the cards only for "One machine type", opening in the flow (`inline`);
  - `::before`/`::after` switched off inside the dialog and on the modal chrome.
  The E2E test injects hostile host CSS (label grid, wide radios, decorated `::before`) and checks the layout.
- **Background image:** it worked with a valid https address, but nothing told the user why other addresses showed nothing. `background-attachment: fixed` also sized the image to the browser window, so a widget showed only a slice, and it is ignored under transformed parents.
  - Now the Background section has:
    - page colour;
    - image address or **Upload image…** (data URI up to 150 KB, like the image widget; schema `bgImage` up to 210 000 characters for `data:image/` only, web addresses still at most 2000);
    - a status line: ✓ loaded with size; "must start with https://"; or "couldn't load an image from this address";
    - **Image fit** Fill / Fit / Tile (`bgFit`);
    - remove.
  - `applyTheme` uses a centred, scrolling image (no fixed attachment). Chat's setTheme accepts `bgFit`.
- **Builder top bar:** the "Dashboard Builder" logo and title are removed; the machine picker is the first item.
- **Dashboard list over the builder:** the list was hidden because the customer navbar raises the builder overlay to z-index 300000. The list and the navbar menu now take a z-index above any open builder overlay (`aboveBuilder()`, at least 10040 / 10050). Edit from the list while the builder is open loads that dashboard into it (asking about unsaved changes) instead of being ignored.
- **Machine-type dashboards in the Dashboard list (editors):** a dashboard saved with "Don't apply now" could only be found in the builder's Open dialog. Editors now get All / Overviews / Machine types filters.
  - Machine-type rows show the type as a badge, and "Not applied" when no assignment (machine, location, customer or personal) names them. This is read from the cached assignment snapshot.
  - Their action is **Open in builder**, previewed on the open machine if it has that type, else the first machine of the type.
  - Viewers still see overviews only. Search also matches the machine type.
- **Table alignment:** numeric columns (every shown value is a number) are centred, header included; text columns stay right-aligned. *(Superseded by D-044: every column centred.)*
- **Navbar menu restyled like the app's dropdowns:** plain text rows (no icons, no taglines; the old tagline is the tooltip), light cyan hover with a 1 px lift and shadow, and a dark bar on the left of the selected row (the dashboard currently shown, in "Show dashboard").
- **Machine page header:**
  - The range chip is replaced by "**Time window**  Last 8 hours" (or "Live · last hour", with a pulsing dot).
  - On the right of the same row is "● **Updated** 2 seconds ago". This comes from the newest data-point timestamp the widgets received: a data clock in core/api.ts, fed by `latest`, `latestMany` and `series`, reset when another dashboard loads. The header's own status read (`lastTelemetry`) is excluded (`latest(..., quiet)`).
  - The text ticks every second. The dot is green under 2 min and amber over 15 min. The tooltip has the exact time.
  - The status pill no longer repeats "· x ago" (that is its tooltip now).
- **Fixes from the live test:**
  - **(a)** The machine page's Edit / Customise opened the builder full screen. The launcher now registers its placement (`setBuilderPlacement`, also on `window.__imexDbbPlacement` for the other library copies), and `openBuilder` uses it when the caller gives none.
  - **(b)** `currentState()` failed on a state parameter that was percent-encoded twice (`%3D` left after URLSearchParams). The new `decodeStateParam()` decodes up to 3 times, restores `+` and base64 padding, and returns null instead of throwing.
- Tests: 93 unit tests (5 new: state decoding, the data clock and quiet reads, wording, theme schema) and 65 E2E scenarios (6 new: section cards and the removed brand; background image status / upload / fit; table alignment; machine-type dashboards in the list; list and menu above a raised builder; machine page Edit placement). The New dashboard, Widget tab, caps, header and list tests were updated for the new controls.

### D-034 "Edit this dashboard" opens below the app navbar too, 5 Oct 2026 (user report)
- **Problem:** on the customer app, the builder opened below the navbar everywhere except "Edit dashboard" (machine page), which opened full screen. The machine page widget calls `openBuilder` without a position. D-033 had it reuse the placement registered by our launcher's `init`, but there were two gaps:
  - the app's own navbar (navbar2) calls `launcher.open` / `dashboardList` directly and never runs `init`, so nothing was registered;
  - a registration from a navbar widget that was later re-created measures a detached element and returns 0.
- **Fix:**
  - `launcher.open()` and `dashboardList()` now register the placement too (`registerPlacement`). A detached navbar element falls back to measuring the page.
  - `openBuilder` without a position, and with no usable registration, measures the app header from the ThingsBoard page itself (`measureHeaderTop()` in builder/builder.ts). The header is:
    - the dashboard widgets that start in the top row, plus widgets overlapping that band;
    - plus thin full-width strips right under it (the status line);
    - widgets taller than 40 % of the window count as page content;
    - 0 (full screen) when there is no such band.
  - Such builders also follow navigation using a URL page key (path + `state` parameter).
  - The setting `builderTop` = 0 still means full screen.
- **Deploy:** the fix is in the library copy of the **machine dashboard (renderer)** widget type, so re-import `imex_dbb_renderer.json` (and the launcher). It works even if navbar2 still embeds an older bundle.
- Tests: 66 E2E (1 new). It covers an app navbar in a ThingsBoard-like grid with no registration (header 50 px + status line 12 px → the builder starts at 62 px), and a stale registration that returns 0 → also 62 px.

### D-035 Local copy of the iMEX demo app (from iserv-demov2, read-only) with the Dashboard Builder, 5 Oct 2026 (user decision)
- **User decisions (5 Oct):** the handoff's plan (deploy D-034 to the local ThingsBoard next to Reports) was first changed to "stay on demo.thingsboard.io", then to: **copy the iMEX demo app from iserv-demov2 to the local ThingsBoard, into the same tenant as Self-Service Reports**, and run the Dashboard Builder there as it is integrated on the server. iserv-demov2 stays **read-only** ("the rule stays"). On the copy: generators every 10 s instead of 1 s, latest telemetry only, new device access tokens, no activation emails, users with a password Akshay chose, no secrets copied.
- **Instances:** iserv-demov2 = ThingsBoard CE **4.2.1**; local (Docker, `C:\thingsboard`) = CE **4.3.1.5**. Credentials in `.env`: `SRC_TB_*` (server), `TB_*` (local), `LOCAL_USER_PASSWORD` (users the import creates).
- **Copy tooling (`scripts/mirror/`):**
  - `clients.mjs`: the server client is read-only by construction. Any non-GET is refused before sending (except login and the Entity/Alarm Data Query POSTs), and so are GETs with side effects (dashboard star/unstar, user tokens, activation links, device API, OAuth, device credentials).
  - `export-source.mjs` → `mirror-data/source/` (git-ignored). It exports dashboards, tenant widget types, images, rule chains with metadata, profiles, customers, users, assets and devices, with attributes per scope, latest values (strict types) and relations. Secret attribute values (`dbb_llm_api_key`, `authToken`, `*token*/*key*/*secret*/*password*`) and Google Maps keys are masked on read (`redact.mjs`).
  - `fetch-static.mjs` + `cdn-map.mjs`: 8 libraries the server serves from its own web UI (`assets/ithena/devextreme-23.2.11/…`) are mapped to public CDN copies. All are byte-identical except daterangepicker, whose minifier comment differs. The folder is named 23.2.11 but holds DevExtreme **23.2.6**.
  - `import-local.mjs`: backs up the local tenant configuration (`backups/<date>/local-before-import`), then creates or updates by name everything listed below. One source→local id map (`mirror-data/idmap.json`) rewrites every server id inside the copied JSON. It is idempotent.
  - `verify-local.mjs` (leftover server ids, generator data), `diff-local.mjs` (pre-existing local entities unchanged), `smoke-local.mjs` (every app state in headless Chromium as a customer user: screenshots + console errors, tokens masked).
- **What was copied:**
  - customer *Ithena Technology*;
  - device profiles Compressor, Dryer, Blower, Weather Station (alarm rules kept; provisioning off);
  - asset profiles DashboardStore (marked `[poc=true]`) and CATALOGUE_STORE_ASSET;
  - 6 rule chains (4 per-type generator chains, *Ithena Telemetry Simulation*, *[UCA] Shift Detection RC*);
  - 9 assets (ITHENA ORG → Pune, Richmond, Mumbai, Bangalore, Austin; System Configuration; DashboardStore with every Builder dashboard; CATALOGUE_STORE_ASSET) and 15 devices, with attributes, latest values and relations;
  - 19 developer widget types and 4 images;
  - the app dashboard **Self Service Dashboard** (12 states);
  - users aradhyab@, imex_service@ and a new admin **akshayr+imex@ithena.ai** (akshayr@ithena.ai already exists in POC Customer Alpha), each with `Role` and `selectedNodes`.
- **Not copied:**
  - *[WESCO] Performance Monitoring V1*, which is broken on the server (its `_wesco_*` widget types are gone), and *Test*;
  - the server's `imex_rpt_*` (the local Reports build is newer) and `imex_dbb_*` (deployed from this repo);
  - the root chain (the local one is used) and the tenant admin;
  - the LLM key: the local `DBBLLM-CONFIG` already exists and is reused.
- **Changes made to the local copies only:**
  1. Generator period ≥ 10 s.
  2. Five TBEL generators fixed. `clamp()` called `Math.max(0.0, v)` with an integer `v`, which fails in TBEL with "argument type mismatch". Dryer 2/3/4 and Weather Station 3/4 stopped producing data **on the server too** (12:32 UTC on 5 Oct). Local: `clamp` converts to double.
  3. Library URLs point at the CDN copies.
  4. `active_alarm_` called `http://3.110.150.117:8080/api/alarm/DEVICE/` with the stored token. It is now same-origin, so a local token never goes to that address.
  5. The Reports widget's `serviceUrl` is `http://localhost:8090`. On the server it is `http://172.67.145.52:8090/`.
  6. Map `gmApiKey` is empty. The map uses OpenStreetMap and works without it.
- **Dashboard Builder on local:** `deploy-node.mjs --go` with `deploy.local.json` = customer *Ithena Technology*, store *DashboardStore*, config *DBBLLM-CONFIG*, `skipAppDashboard: true` (new option; the copied app dashboard already hosts the widgets, as on the server). The catalogue copied from the server was passed back unchanged (Weather Station 18, Compressor 33, Dryer 20, Blower 21 keys).
- **Two bugs in our code found on local, fixed:**
  - `core/live.ts` hard-coded `wss://`. On a plain-http ThingsBoard the v2 socket failed and the legacy fallback put the JWT into the WebSocket URL. The scheme now follows the page (`secure` option).
  - ThingsBoard 4.3 removed `GET /api/relations/info?fromId=|toId=`, which now returns 500; the path form `/api/relations/info/{from|to}/{type}/{id}` is the only one left. 4.2 has only the query form. `core/api.ts` `relInfo` tries the path form first and after one 404 uses the query form for the page.

  Also in `deploy-browser.js`: relations are saved at `/api/v2/relation` (4.3), falling back to `/api/relation`.
- **Verified on local:**
  - all 15 machines receive data every 10 s;
  - no server ids are left in the dashboard, rule chains, attributes or users. The only exception is the "by" user id of two Builder dashboards saved by server users who were not copied: a label only;
  - every entity, profile, rule chain, dashboard and widget type Reports had before is unchanged (`diff-local.mjs`);
  - the map page renders; the remaining errors per state are listed in the widget review (developer widgets: `authToken` not set yet, 4.3 incompatibilities in `navbar2` and the listing, several DevExtreme versions on one page).
- **Tests:** 96 unit tests (3 new: ws:// on http, relation infos on 4.3 and on 4.2) and 66 E2E. Two E2E tests opened the property / machine picker by clicking the control's centre. With Inter actually loaded (internet on this PC), the centre is the selected chip's ✕, so the click removed the property. They now click the caret. The harness has no WebSocket server; its console filter now also ignores the ws:// handshake error, which used to be an ERR_SSL error and was ignored by accident.

### D-036 Builder next to an app side menu; headless launcher, 5 Oct 2026 (user decision)
- **Why:** the iMEX app is getting a side menu instead of the top navbar (UI redesign, built as native ThingsBoard widgets in a separate repo, `D:Claude CodeiMEX App UI`). The builder could only start below a navbar (`builderTop`, D-030), and its API (`window.IMEX_DBB`) only existed when our navbar widget drew its own pencil icon.
- **App shell insets.** An app shell declares the space it keeps for itself with two CSS custom properties on `<html>`: `--imex-app-inset-left` and `--imex-app-inset-top` (px), and fires the window event `imex-app:insets` when they change (menu collapsed / expanded).
  - The builder overlay starts at that left edge. If the top inset is set (also `0px`), it replaces the navbar measurement; if it is not set, the D-030 / D-034 behaviour is unchanged.
  - The builder re-places itself on that event and on window resize. An inset of more than 40 % of the window is ignored, like the top offset.
  - With an inset the overlay uses z-index 999, so the menu's flyouts and the app's own menus open above it.
  - CSS properties and an event, not a function call, because every widget type has its own copy of the library and the side menu is not our code.
- **Headless launcher.** New navbar-widget setting `headless`: the widget draws nothing and only provides `window.IMEX_DBB` = `open(opts)`, `newDashboard()`, `dashboardList()`, `isEditor()` (Promise), `actions()` (the machine page's edit actions, same as `window.__imexDbbActions`), then fires `imex-dbb:ready`. An app menu calls these instead of reimplementing them. Put the widget in a 1×1 cell of every state.
- **Files:** `widgets/src/builder/builder.ts` (`appInsets`, `placeBelowNavbar`), `widgets/src/entries/launcher.ts` (`init`, headless branch), settings form in `widgets/widget-types.mjs` and `widgets/deploy/deploy-browser.js`, `widgets/harness/harness.ts` (`__mountLauncher`).
- **Tests:** 96 unit, 67 E2E (1 new: builder right of a 248 px menu with top inset 0, follows the collapse to 72 px, headless widget draws nothing, `isEditor`, Dashboard list through the API). The Dashboard-tab theme test picked the font while the panel was still redrawing after the preset click and failed about once in several full runs; it now waits 150 ms first.
- **Deployed** to the local ThingsBoard (build 2026-10-05T13:58:20Z). Not on iserv-demov2.

### D-037 Scope relations kept for the browser session, 5 Oct 2026 (user decision)
- **Why:** the load review of the app (UI repo, `docs/LOAD_REVIEW.md`) measured 2 relation calls per location in the user's scope on every page load: 10 for an admin with 5 sites. The library is loaded again on every page of the app (the headless launcher of D-036 is on each state), and the in-memory cache of `entries/common.ts` does not survive that. 50 locations would cost 100 calls per page change. Akshay: "Yes, please fix that."
- **What:** `buildTree` (`core/scope.ts`) keeps the two relation results in `sessionStorage` under `imex-dbb-rel:<userId>:<root ids>` for `REL_CACHE_MS` = 10 minutes. Per user and per root set, so another login or a changed `selectedNodes` asks again. A failed relation call is not stored. Without `sessionStorage` nothing changes.
- **Cost of it:** a machine or site added to the hierarchy shows up in the builder up to 10 minutes later in a browser tab that was already open. A new tab or sign-in sees it at once. Entities, names and assignments are not cached: only the Contains relations.
- **Measured on local:** relation calls per page load for the admin went from 10 to 0 after the first page of a session.
- **Tests:** 97 unit (1 new: second load makes no relation calls; another user, an entry older than the limit do), 67 E2E.
- **D-050:** `REL_CACHE_MS` is now 2 minutes, the app's time for the same key, which it shares. The key holds the grant ids in the access core's normalized order.

### D-038 Machine page header shows the machine name again, 5 Oct 2026 (user request)
- **Why:** since 28 Sep 2026 the machine page's header left out the machine's name because the app's navbar showed it. The app now has a side menu and no navbar (D-036). Akshay: "When a dashboard is selected there is no title for that page meaning user wont understand what dashboard he/she is looking at - add that."
- **What:** the header line starts with the machine's label as the title (17 px, bold), then `org › site · dashboard name`, the status pill and the time window. Still one line, at most 48 px high. The Dashboard Overview page already had the dashboard's name as its title; it uses the same title style.
- **Files:** `widgets/src/entries/renderer.ts` (header markup, `.dbb-rtitle`, `.dbb-crumb-d`); E2E test "machine page header" now expects the title.
- **Deployed** to the local ThingsBoard (build 2026-10-05T17:32:07Z). Not on iserv-demov2.
- 6 Oct 2026: the title is shown only when the app's side menu is on the page (`#imx-menu-root` or `html.imx-menu-shift`); an app that still has its navbar keeps the line as before, so a server deploy does not show the machine name twice. Harness flag `?shell=1`; E2E tests for both cases. The theme font option's default reads "Same as the app (default)".

### D-039 App font and no platform name, 5 Oct 2026 (user request)
- **Why:** Akshay: use the side menu's font (Inter) throughout the application, with font options in the app's Configuration page; and "No mention of Thingsboard anywhere - that is a strict guideline - end user do not need to know underlying framework / platform".
- **What:** the default font stack is `var(--imx-font, Inter, …)`: the app's chosen font (set by its side menu on `<html>`) wins, Inter otherwise. A dashboard with its own theme font keeps it (`data-dbb-font` on the root, which the app's page-wide font rule skips). The chat prompt gets the rule "Never name the software platform, framework or vendor the app is built on (for example ThingsBoard); call it "the app" or "iMEX"" and calls the admin pages "the admin pages of the app".
- **Files:** `widgets/src/render/theme.ts` (`fontStack`, `applyTheme`), `widgets/src/core/chat.ts` (prompt).
- 6 Oct 2026: the app's default font is DM Sans; `INTER_STACK` starts with it so the fallback matches the app.
- **Deployed** to the local ThingsBoard. Not on iserv-demov2.

### D-040 Read-only dashboards on half the columns on small screens, 6 Oct 2026 (user request)
- **Why:** "Check if all the pages look good when the side bar [is] expanded and collapsed … nothing should break even on smaller screens." At 1024 px with the app menu open, or 800 px, a 1-column widget of the machine page was about 48 px wide and its value was cut off.
- **What:** a read-only grid whose column would be narrower than `COMPACT_COL_W` (58 px) shows the dashboard on 6 columns: every width halved (rounded up, at least one column), heights kept, widgets packed in reading order with no holes (`compactLayout`). The stored layout is never changed; the editor (Dashboard Builder) always shows 12 columns. Switching happens on resize, like the column width.
- **Files:** `widgets/src/render/grid.ts` (`COMPACT_COL_W`, `compactLayout`, `Grid.layout/computeView/rect/setHeight`); unit test "compact layout halves the columns without overlaps or zero widths" (98 pass); E2E all pass.
- **Deployed** to the local ThingsBoard. Not on iserv-demov2.

### D-041 Dashboard list as a page for the new app (headless API `dashboardPage`), 7 Oct 2026 (user request)
- **Why:** Akshay: the Dashboard list pop-up fitted the current iSERV PM / iMEX, but with the new side menu "the pop-up thing does not go with the new UI" — the list should be a page. The change must not alter the main product: the pop-up stays for the navbar launcher.
- **What:** `dashboardList(tbCtx, editor, host?)`: with a `host` element the same list (search, A–Z / recent, kinds, Open / Edit, keyboard) is drawn inside it as a page: no backdrop, header, Escape or click-outside; opening a dashboard leaves the page in place; a save or delete in the builder (CHANGED_EVENT) redraws it; the returned `destroy()` removes it. Exposed only in headless mode (D-036) as `window.IMEX_DBB.dashboardPage(host)`. CSS `.dbb-dl-inline`. The new app's widget `imex_dashboards_page` (iMEX App UI repo) uses it.
- **Files:** `widgets/src/entries/launcher.ts`; E2E in the D-036 test (inline, static, no header, Escape keeps it, destroy removes it).
- **Deployed** to the local ThingsBoard. Not on iserv-demov2 (there the navbar launcher and its pop-up are unchanged).

### D-042 Live values over ThingsBoard's own WebSocket (one connection per page), 7 Oct 2026 (user request)
- **Why:** Akshay asked that the widgets use the WebSocket and share connections, so each page holds as few as possible. The live hub (D-021) opened a WebSocket of its own; the ThingsBoard dashboard keeps one for its widgets, so a machine page had two connections as soon as any other widget subscribed (in the new app the side menu's alarm badge does).
- **What:** `core/tb-socket.ts`: `TbSocket` looks like a WebSocket to `Live`, which sends its usual TIMESERIES commands; each becomes one `subscriptionApi.createSubscriptionFromInfo('latest', …)` of a ThingsBoard widget context, and the pushed values come back as the usual replies. Live's cache, history, readiness and REST fallback are unchanged. Every iMEX widget lends its context on init (`liveLend`) and takes it back on destroy (`liveRelease`); the newest one still on the page carries the subscriptions; when it goes, the hub reconnects at once through the next (`Live.reconnect()`, cached values kept). Without a context, or without the subscription API, the hub opens its own WebSocket exactly as before (so older platform versions and the test harness are unaffected).
- **Measured on local (iMEX App UI repo, `measure-pages.mjs`, `live-check.mjs`):** machine and Dashboard Overview pages 1 connection (were 2 with the new app's menu), Builder commands ENTITY_DATA through ThingsBoard, values change on their own, no REST polling of latest values, still one connection and live after Machines → machine page.
- **Files:** `widgets/src/core/tb-socket.ts` (new), `core/live.ts` (`throughTb`, `reconnect`, `liveHub` connects through `connectLive`), `entries/common.ts` (`liveLend`, `liveRelease`), `entries/renderer.ts`, `listing.ts`, `launcher.ts` (lend on init, release on destroy). Unit tests `widgets/test/tb-socket.test.ts` (5); all 103 unit and all E2E pass.
- **Server:** additive and self-falling-back; on the current navbar app it moves the machine page's live values onto the dashboard's connection the same way.

### D-043 The iMEX kit in the Builder: loading placeholders, hairlines, busy buttons, value meter, 9 Oct 2026 (product owner: modern, theme-aware progress bars)
- **Why:** the iMEX app (App UI repo, its U-027 and U-029) now draws every loading state from one stylesheet, the "kit" (`widgets/_shared/kit.css`), in the theme's colours: hairlines, skeletons, busy buttons and value meters. The Builder showed empty cards until the first draw, "Loading…" text, a black spinner pill and a plain level bar.
- **What:**
  - `render/kit.ts` (new; the same exports as Reports' `widget/src/kit.ts`): `ensureKitCss`, `progressBar`, `topProgress`, `withBusy`, `skeletonRows`, `cardSkeleton`, `pageBusy`, `kitToast`, `kitConfirm`. The CSS comes from `render/kit-css.ts`, generated by the App UI's `scripts/export-kit.mjs` (never edited here). It goes into `<head>` once as `#imx-kit-css` with a `data-v` version; the newest copy wins, whichever product injected it. Colours follow the dashboard theme through `.dbb-root{--imx-prog-fill:var(--accent);--imx-prog-track:var(--line)}`; the dark presets use the kit's `.dbb-dark` rules.
  - Cards (`render/widgets.ts renderWidget`): a placeholder in the shape of the widget type (number, ring, bars, rows) until the first draw, shown only after 150 ms so a draw from the live cache never flashes. A redraw for a new time range or theme (`WidgetHandle.update`, called by `Grid.setEnv` for the same machine) keeps the content and shows a 2 px hairline on the card; live pushes and timer redraws stay silent. Another machine re-creates the cards (placeholders, never the old machine's values under the new header).
  - Machine page (`entries/renderer.ts`): the header shows placeholder bars instead of "Loading…"; the app's page bar runs while the page resolves and while the first draws are pending (`pageBusy`, window event `imx-progress`).
  - Builder: `setBusy` also shows a hairline at the top of the editor body; the chat's "Working…" bubble has a sliding bar; the start screen's "Recently updated" placeholders use the kit skeleton; the busy pill's spinner takes the accent colour. The navbar button is busy while the builder opens (`withBusy`). The Dashboards page shows placeholder rows until the list is read, and a message if it fails.
  - The **progress widget** looks like the app's value meter: rounded 12 px track, the fill fading from the rule colour (or the accent) to a lighter tone, `role="meter"` with its values; the threshold ticks stay. Vertical bars get the same fill.
  - `.dbb-btn.icon.danger:hover` (Delete in the top bar) uses the app's `--imx-bad-bg` / `--imx-bad-tx`. Button `title`s are turned into the app's tooltip by the kit (nothing to do here).
- **Files:** `render/kit.ts` (new), `render/widgets.ts`, `render/grid.ts`, `render/theme.ts` (skeleton and meter CSS), `entries/renderer.ts`, `entries/launcher.ts`, `builder/builder.ts`, `builder/styles.ts`. Tests: `widgets/test/polish.test.ts`.

### D-044 Every table header and value centred, 9 Oct 2026 (product owner rule; supersedes D-033's table alignment and D-027's right-aligned count)
- **Why:** the app's rule is now "every table header and value centred" (App UI U-030). D-033 had centred numeric columns and right-aligned text columns; D-027 right-aligned the widget count in the Open dialog.
- **What:** `.dbb-table` headers and cells are centred and vertically middle (`render/theme.ts`); the per-column `num` / `txt` classes are gone (`render/widgets.ts`). The Open dialog's grid cells, the machine-type pill and the widget count are centred (`builder/styles.ts`); the names keep their ellipsis. The unused `.dbb-pick` CSS is removed. Table cells get an explicit 12 px size and the page's font, so ThingsBoard's own table styles can't enlarge them on the canvas.
- A coloured cell (colour rule) keeps its tint but has a thin outline instead of the 3 px bar on its left edge (the app's "no coloured left edge" rule).
- The centring rule supersedes D-033's right-aligned text columns. The E2E scenario that checked D-033 (`widgets/e2e/builder.e2e.mjs`) is now "D-044: table centres every column, header and value": every header and cell, the Machine column included, must be centre / centre.

### D-045 Toasts go to the app's one toast stack, 9 Oct 2026 (product owner: no ThingsBoard toast, one themed toast)
- `builder/ui.ts toast()` hands the message to the iMEX app's toast stack (`window.imxToast`, bottom right, themed; ok / warn / error) when the app is on the page, and keeps its own dark toasts only without it (the stand-in app, the harness). That covers all 33 Builder call sites and the machine page's dialogs. The navbar's red error banner (`alertInline`) does the same.
- The token-refresh call through ThingsBoard's HttpClient (`core/api.ts bindWidgetContext`) passes `{ignoreErrors, ignoreLoading}`, so it can never raise a ThingsBoard toast or its loading bar; the 401 refresh still runs in ThingsBoard's interceptor.

### D-046 Fewer requests and subscriptions, 9 Oct 2026 (product owner: WebSocket over REST, no duplicate connections)
- **One subscription for many machines** (`core/tb-socket.ts`): Live's commands that arrive in the same tick (a page drawing many machines, a reconnect) become ONE `createSubscriptionFromInfo('latest', …)` with one entity per machine and its own keys, instead of one per machine. The pushed data is split back per machine, and a machine whose values did not change gets no reply, so it is not redrawn. Removing one machine (more keys, or unused for 3 minutes) re-creates the group in the next tick.
- **Alarm counts pushed** (`watchAlarmCounts`, alarmCount datasources through the same connection): `api.activeAlarmCounts` (listing cards) reads them and makes no REST query (up to 50 machines; REST beyond that or without a ThingsBoard context). `api.alarms` (the alarm list widget) keeps its list while the entity's pushed counts (active, unacknowledged, all) are unchanged, for up to a minute (the window's start moves on); without the counts it is the old 15 s cache.
- **Chat reply pushed** (`watchAttribute`, `core/chat.ts`): the `dbb_chat_resp_<user>` attribute is subscribed before the request is written, so the reply arrives as soon as the relay saves it; a REST read every 10 s is the safety net. Without a ThingsBoard context, or if the subscription does not answer, it polls every 1.2 s as before.
- **Dashboard list read once** (`core/store.ts listDashboards(ctx, maxAgeMs)`): the navbar's Dashboard list and the Dashboards page (asked for twice in a row) reuse a read less than 5 s old unless any attribute was written meanwhile through the page (`api.writeEpoch`). The builder's start screen and Open dialog always read fresh (another user may have saved meanwhile).
- **Relation cache shared with the app** (`core/scope.ts`): the key `imex-dbb-rel:<user>:<roots>` and its shape `{at, down, up}` are also used by the app's `imxShell.tree` and shift directory; an entry of another shape is ignored.
- Tests: `widgets/test/tb-socket.test.ts` (7 new: batching, changed-only replies, group re-creation, counts, attribute), `widgets/test/polish.test.ts` (list cache, chat reply without polling).

### D-047 Shift time ranges: Current shift and Previous shift, 9 Oct 2026 (user decision: all consumers of the shift configuration in one go)
- **What:** dashboards and widgets get two more time ranges, `shift` (the current shift so far) and `prevshift` (the last shift that has ended), next to Realtime and Historic 1–8 h. The builder's time range has a third button, **Shift**, with Current / Previous; the widget's own range and the chat (`setTimeRange`) offer them too.
- **Where the shifts come from:** Configuration › Shifts in the iMEX app (App UI `docs/SHIFTS.md`): `imexShifts` on the machine, its site and the organisation asset, `imexTimeZone` on the assets, and System Configuration as the last level. `core/shifts.ts` builds that chain from the user's scope (`ctx.nodes`, then the ancestors above the scope root) with one Entity Data Query for the assets, one for the machine and one lookup of System Configuration per page (`api.shiftAttrs`, `api.systemConfigShifts`), keeps it 5 minutes, and reads again at once when `imexAppConfig.shiftsRev` changes. The calendar maths is `core/shiftcal.ts` (the shared core). The developers' `shift` attribute is never read.
- **Which calendar:** the dashboard's machine (machine page), else the widget's first machine. `schema.rangeWindow` gives the window: current shift start to now; between two shifts the previous shift (the header says "Between shifts"); `prevshift` the last ended shift (alarm lists then also stop at its end, `api.alarms` `endTs`).
- **No shifts set:** widgets that show latest values are unaffected; time-based ones say "No shifts are set up for this machine's site. An admin sets them in Configuration › Shifts." The header shows "No shifts set". Nothing is guessed.
- The machine page header names the shift ("Morning · 6:00 AM–2:00 PM" in the app's clock) and refreshes it every 30 s, so it rolls over at the shift change; the widgets compute their window on every redraw. The times are wall times in the **site's zone**, as the app's Sites and Andon pages show them; when the browser is in another zone, the zone's city is added ("… (New York time)"). `shifts.shiftWindowText`. In the builder the Current / Previous picker's tooltip gives the same text for the selected machine.
- Cache keys of window reads now include how long ago the window ended, so a shift that ended earlier never shares an entry with a window of the same length ending now.
- Series of windows that don't slide with the clock (`api.series`): a past window (the previous shift) is keyed by its start and end, so it is not read again every minute; the current shift so far (`fixedStart`) is keyed by its start and extended with the pushed live points like a rolling window (re-read after 5 minutes). Before, both were a new REST read on every 60 s refresh, because their length or end offset changed.
- No shift in the last 14 days (for example an explicit "No shifts" version): the time-based widgets say so instead of "No shifts are set up".
- An older build reads `shift` / `prevshift` as Realtime, so a saved dashboard still opens there.
- Tests: `widgets/test/polish.test.ts` (ranges and labels, `rangeWindow`, the chain machine › site › organisation › System Configuration with zones and a machine override, caching and `shiftsRev`, no shifts, the `shift` attribute never read); `widgets/test/shiftrange.test.ts` (header text in the site zone, between shifts, no shifts; series cache of the current and the previous shift with pushed values).

### D-048 Window aggregates kept current from pushed values, 9 Oct 2026 (QA round 1: REST reads every minute on the machine page)
- **Why:** with the WebSocket up, the machine page and Dashboard Overview still sent 3 REST reads a minute (the summary widget's Min / Avg / Max over 1 h, `agg=MIN|AVG|MAX&interval=3600000`): the 60 s safety redraw found the 60 s cache of `aggValue` expired every time. The product owner's rule is WebSocket over REST.
- **What:** `core/api.ts windowAgg` replaces the `getCached` read in `render/widgets.ts aggValue` (summary, bar per machine, donut per machine). While the socket is live and the key's live history is complete since the read, a window ending now is read once and then kept current from the pushed points: MIN / MAX / SUM folded in exactly, AVG through the window's sample count (`agg=COUNT`, read next to the AVG; checked on local TB 4.3: COUNT over 1 h = 360 = the raw points). It is read again once the window has slid by 1/12 of its length (between 1 and 5 minutes; 5 minutes for 1 h and longer), because points drop out at its start. The current shift so far (fixed start) loses no points: one entry by its start, read again after 5 minutes. A past window (the previous shift) is kept 5 minutes and takes no pushed points. Without a complete live history (subscription not ready) it is the old 60 s cache; with the socket down a REST read on every redraw, as before.
- **Effect:** summary widget on a 1 h window: 3 reads a minute become 4 reads every 5 minutes (MIN, AVG, COUNT, MAX), whether or not values are pushed. The safety redraw itself stays at 60 s (latest values and series come from the live cache and make no call).
- Tests: `widgets/test/windowagg.test.ts` (8: no read on the safety redraw, exact folding of pushed points, empty window, slide limit of a short window, current shift, previous shift, subscription not ready, socket down). `widgets/test/fake-tb.ts` serves `agg=COUNT` and records full URLs.

### D-049 Window aggregates wait for the subscription on the first draw, 9 Oct 2026 (QA round 2: machine page reads)
- **Why:** QA round 2 still listed 3 timeseries reads a minute (MIN / AVG / MAX over 1 h) on the machine page and Dashboard Overview. That measurement was taken on a bundle built before D-048 (no `agg=COUNT` reads; bundle length 491,659 against 493,130 for the D-048 build now deployed on local). A read-only re-run of the QA connections probe on the D-048 build (cold load, 3 idle minutes, machine and dashboard_overview) showed 4 timeseries reads in those 3 minutes. They were one burst at the first safety redraw. On the first draw the summary's key was still being added to the device's subscription, so the first read could not be kept current and it was read again 60 s later: MIN, AVG, COUNT and MAX.
- **What:** `core/api.ts windowAgg` waits up to 1.5 s for the key's subscription to become ready before a read of a window that ends now and has no complete live history yet (`Live.waitReady`, the same wait D-022 uses for latest values). The read is then already one that is kept current: AVG is read with its COUNT. `fetchedAt` is taken after the wait, so it is never before the subscription's `readyAt`. The wait returns at once when the socket is down or the subscription failed. There is no wait for a past window or once the subscription is ready.
- **Effect:** the first safety redraw makes no REST read. A 1 h summary window costs 4 reads at load, then 4 every 5 minutes, as D-048 intended. The safety redraw stays at 60 s, the remedy the QA finding offered first, rather than raising it to 5 minutes.
- **Tests:** `widgets/test/windowagg.test.ts` +2, 10 in total. One checks that the first draw waits, reads with COUNT and makes no read over the next 4 safety redraws. The other checks that there is no wait once the subscription is ready or for a past window.

### D-050 Shared access and role cores: WHERE from imexAccess, WHAT from imexRoles, 9 Oct 2026 (product owner decisions, access + roles release)
- **Why:** the iMEX app moves equipment access and permissions to two shared cores with one set of test vectors for every runtime: App UI `widgets/_shared/access.js` and `perm.js`, Python copies in Reports and AIML, and this TypeScript port. Before, the Builder read `selectedNodes` with its own parser and decided everything with `isAdmin` (`Role` Admin / Customer Admin / Administrator, or `dbbAdmin`). Access is now by id from the live Contains tree: a machine added under a granted site shows everywhere, and a fixed machine never grows. A role says Hidden / View / Full per page, plus named actions.
- **Cores:** `core/access.ts` and `core/perm.ts` are line-by-line ports of the App UI cores: same names, same answers on bad data. The browser parts (`resolve`, `invalidate`) are not ported. `widgets/test/access-vectors.json` and `perm-vectors.json` are **byte-identical copies** of the App UI's `tests/*-vectors.json`. `access.test.ts` and `perm.test.ts` run every section, including the JavaScript-only ones (selection, labels, compact, snapshot, templates, migrate). Copy the files again whenever the App UI changes them; `node scripts/export-kit.mjs --vectors` in the App UI repo checks all copies.
- **WHERE (`core/scope.ts loadUserContext`):**
  - `imexAccess` (`{v:1, grants:[{id, type, mode}]}`) comes first. The legacy `selectedNodes` is read only while it is absent: every shape seen so far; entries without an id are matched by name, then label, among the customer's assets and devices; a bare uuid that is a machine is asked again as a DEVICE.
  - No grants, an empty list or an unreadable `imexAccess` = **no equipment** (fail closed). An invalid imexAccess never falls back to selectedNodes.
  - The tree: one relations query FROM each ASSET 'all' grant and one TO above every grant, then the access core (`resolveTree`). `ctx.nodes` = the granted machines, the assets under 'all' grants and the **nav nodes**: the ancestors of every grant (`Node.nav = true`), shown as the path. Nothing below a nav node is granted by it, and its children are only what the user sees.
  - `ctx.rootIds` = the visible tops. `ctx.allRoots` = the 'all' grants; the first is the default location of a new "All machines of a type under a location" widget. `ctx.coversAll` = every top of the organisation is an 'all' grant; it replaces `rootsAreTop`, which stays one release as an alias.
  - Tenant admins are unrestricted; the customer's top assets make the tree.
- **Queries split:** `inScope` is gone. `isGrantedMachine` = a granted machine (shown, openable, a target of the user's changes). `isVisibleNode` = in the tree, nav nodes included. `holdsAll` = a location the user holds in full: an 'all' grant or under one, never a nav node. `store.canApply` 'node' and the chat's node target need `holdsAll`; 'devices' needs granted machines; 'customer' needs `coversAll`. `deleteDashboard` leaves the assignments of nav nodes alone, because they are outside the user's scope.
- **WHAT:**
  - `imexRole` is looked up in the role store `imexRoles` on the customer's "System Configuration" asset: the side menu's asset when the app is on the page, else one entity query by name. The app's sessionStorage copy `imex-roles:<customerId>` is used instead while it is under 2 minutes old. It has the same shape `{at, raw}`, and the Builder writes it after a read, so the app reuses that too.
  - Without `imexRole`: the legacy `Role` / `dbbAdmin` (Admin, Customer Admin, Administrator or dbbAdmin = Admin; anything else = Viewer). No configuration asset (POC customers) = the built-in Admin and Viewer.
  - A failed store read = the built-ins with a warning, so a custom role then acts as Viewer. Unreadable user attributes = every page hidden.
  - `ctx.perms` answers `page / can / canState`. The three Builder flags:
    - `canBuild` (`dashboards.build`): open the Builder; customise, reset and thresholds on the machine page; the edit menu; `IMEX_DBB.isEditor()`.
    - `canApplyMany` (`dashboards.applyMany`): more than one machine, a location or the customer; the chat's apply proposals; changing a dashboard that is already shared (see below).
    - `canDeleteAny` (`dashboards.deleteAny`): delete dashboards owned by others.
  - `isAdmin` stays one release as an alias of `canBuild`. `ctx.role` is the role's name.
- **Shared dashboards:** `Builder.save` offers "Save as copy" to a role without `dashboards.applyMany` that edits a dashboard used by several machines or applied to a location or the customer. Before, this was the "non-admin" branch, unreachable because only admins could open the Builder. The plan named `canBuild` for this guard, but with `canBuild` it would stay unreachable. So it follows `applyMany`, the permission that guards changing many machines at once. The built-in Admin, the Supervisor template and every "+ Builder" migration variant hold both, so nothing changes for them.
- **Page gates:** the renderer (machine = Machines, dashboard_overview = Dashboards), the listing (listing = Machines, default = Fleet overview) and the Dashboard list (Dashboards) show the app's "You don't have access to this page" empty state when the role hides the page, before any data request. It is `NO_ACCESS_HTML`, with the same wording and lock icon as `imxShell.noAccess('page')`. A state that is no catalogue page is View. The navbar icon is removed when Dashboards is Hidden.
- **Settings that are now no-ops** (documented in `entries/launcher.ts`): `adminOnly`, `hideForRoles` and `chatEnabledRoles`. The role's `dashboards.build` decides who may edit. A role whose Dashboards page is Hidden gets no icon. Everyone who may build may chat; the `chatEnabled` switch stays. The settings form in `widgets/widget-types.mjs` still lists them.
- **Freshness:**
  - The page context (5 minutes, `entries/common.ts`) is dropped on the app's `imx-access-changed` and `imx-perm-changed` events.
  - It is also reloaded, without a request of its own, when the app's fresh copies differ from what it was built from (`slotStale`): `imex-access:<userId>.sig` (the granted ids in normalized order) and `imex-roles:<customerId>` (the store's `rev`).
  - D-037's relation cache goes from 10 to **2 minutes**, the time the app's `imxShell.tree` uses for the same key. So a machine added under an 'all' grant shows in the Builder within the 5-minute context, the access design's target for the Builder listing. The relations key is `imex-dbb-rel:<userId>:<grant ids in normalized order>` (`access.rootKey`), shared with the app.
- **Cost:** one more request per context load, for the role store: 9 instead of 8 for a user with one grant, or 8 when the app's copy is fresh. A tenant admin reads no role store.
- **Trust model:** unchanged (D-012). Visibility and permissions are app-level and enforced in the browser only. A customer user can still read every device of the customer and write their own user attributes (including `imexAccess` and `imexRole`) through the REST API. A follow-up is logged in the App UI repo: user and role writes through a small service.
- **Tests:** 217 unit, in 3 new files:
  - `access.test.ts` (11) and `perm.test.ts` (14) run every vector.
  - `access-scope.test.ts` (18): imexAccess before selectedNodes; 'all' vs fixed with a machine added later; nav nodes and paths; coversAll; fail closed; a deleted grant; a legacy bare-uuid machine; the shared relations key; a custom role's three flags; a location held in full; customise; a role that is gone; no store; the legacy mapping; the app's role store copy; a failed store read; unreadable user attributes; a tenant admin; `slotStale`.
  - `fake-tb.ts`: the sample's locations have uuids (the short names stay aliases); new `asGrantee`.
  - E2E: the "Widget tab" scenario must select the location by its new uuid (2 lines in `widgets/e2e/builder.e2e.mjs`). With that change, all pass.

### D-051 A deleted granted root drops out; any other failed relation call fails closed, 10 Oct 2026
- **Why:** the app's `imxShell.tree` failed the whole access when one granted root had been deleted (ThingsBoard answers its relation query with 404), so the user saw "Your access could not be checked" everywhere. The fix is in all four loaders (app, Reports, AI Insights, Builder) so they answer alike.
- **Builder (`core/scope.ts` `buildTree`):** a relation call answered **404** adds no relations and is not a failure: the root is reported as gone by the access core ("A location / machine assigned to you no longer exists."), the rest loads, and the result is cached. **Any other failed call** (403, a 5xx after the retries) no longer gives a silent partial tree: a customer user gets no equipment and the warning "Your equipment access could not be checked. Reload the page." (nothing cached); a tenant admin keeps what was read.
- **Shared cache entry:** `imex-dbb-rel:<user>:<root ids>` now also carries `types` (the roots' entity types, comma-joined), written by both the app and the Builder. An entry whose `types` differ is ignored (an entry without it still counts), so a legacy grant asked first as an ASSET (404) and again as the machine it is is not served the first, empty answer.
- **Tests:** `access-scope.test.ts`: a deleted location drops out and the relations are cached; a failed call fails closed. `fake-tb.ts`: `POST /api/relations` answers 404 for a root it does not have (or of another type), as ThingsBoard does. 219 unit + E2E pass.

### D-052 Tenant admin: the app's tops and tree are shared; the headless launcher asks the role alone, 10 Oct 2026
- **Why (verifier, leftover L4):** a cold load of the app's `default` state as a tenant admin sent 19 to 26 relation requests (target: one per tenant top). 14 came from the Builder: the headless launcher (on every page) built the whole user context at init, and in tenant mode `loadUserContext` walked up from every customer asset (8× `GET /api/relations/info/to/ASSET/<id>`) and then asked FROM and TO per top (6× `POST /api/relations`) under a key the app's tree never uses. Customer users already shared the app's entry (2).
- **Headless launcher:** `isEditor()` is asked when first needed and from the role alone (`entries/common.ts userPerms`: the page's context when one is loaded or loading, else `core/scope.ts loadPerms()` = `/api/auth/user` + the role attributes + the role store or the app's copy; a tenant admin: the first call only). No tree, no relation request. The context loads when a Builder action needs it (open, Dashboard list). A failed role read answers false and is asked again next time.
- **Tenant tops and tree (`core/scope.ts tenantTree`):** the same as the app's `imxShell.scopeTree` and in its shape. Tops = the app's copy `imex-tops:<userId>` ({at, ids}, 2 minutes) or `api.locationTops()` (2 entity queries, as the app; the copy is written): the assets that Contain machines and lie below no other asset, of the whole tenant, sorted by id (= `normalize()` order of 'all' grants). Tree = the shared entry `imex-dbb-rel:<userId>:<every top>` ({at, down, up: [] per top, names: true, types}) or one `POST /api/relations/info` FROM per top (`api.relationInfosTree`, with names, because the app only reuses an entry that has them); nothing is asked above a top. The customer's tops are the tops among the customer's assets; their lists go to `buildTree` (new `pre` argument: no cache read or write, no request). When the tops cannot be read, the old walk up from each asset is the fallback.
- **Behaviour change (LOCAL, Ithena Technology, checked read-only):** the tenant admin's roots were ITHENA ORG, System Configuration and CATALOGUE_STORE_ASSET (every customer asset without a parent asset, also configuration assets with no machines); now ITHENA ORG only, as in the app. `clearRelCache(userId)` also drops `imex-tops:<userId>`, as the app's `imxAccess.invalidate` does.
- **Expected requests (tenant admin, cold `default`):** the app's 4 FROM only (the Builder asks none). A Builder page after an app page: none from the Builder. A Builder page whose context loads at the same moment as the app's tree may still ask the 4 FROM itself (there is no in-page sharing between the app's `imxShell` and the library, only sessionStorage).
- **Tests:** `access-scope.test.ts` (+5): cold tenant load = one `relations/info` FROM per top and both copies written in the app's shape, the next load none; warm from the app's copies = no relation request and only the customer's tops; failed tops query = fallback walk; `clearRelCache` drops the tops copy; `loadPerms` (tenant one call; custom role; viewer). `fake-tb.ts`: `POST /api/relations/info`, entity queries `entityType` (paged) and multi-root `relationsQuery` TO `fetchLastLevelOnly`. 217 unit + E2E pass.

### D-053 A fleet banner counts only the viewer's equipment, 10 Oct 2026
- **Why (critic, LOW K9):** the design pass (D-026) wrote its author's counts into the banner ("All Plants Across the Globe · 5 machines · 2 locations"). A user with 2 granted machines, or with none, read the author's numbers (no data leaked: every widget already said "No data in your scope").
- **Placeholders:** new text-widget built-ins `{{machines}}` and `{{locations}}` ("2 machines", "1 location"). `render/widgets.ts fleetCounts(env, widgets)` = the union of every widget's `resolveBinding` devices (the user context from the shared access core, so the same equipment the widgets show) and their distinct locations in that context. The Grid passes the dashboard's widgets in `RenderEnv.widgets` and redraws text widgets when a binding changes (the builder). Without `env.widgets` the placeholders show an em dash. `placeholderKeys` does not fetch them as telemetry.
- **New banners:** `core/design.ts` writes `{{machines}} · {{locations}} · live · {{date}} {{time}}` (the locations part only when the author's draft has locations, as before). The chat prompt and the text editor hint name the two placeholders.
- **Stored banners (no data migration):** `liveFleetLine` reads the design pass's old line (`<n> machine(s)[ · <n> location(s)] · live · {{date}}`, also with `&middot;`) as the placeholders at render time. Any other text with numbers is left alone. LOCAL store (read only): 5 dashboards carry the old line, among them All Plants Across the Globe, Pune Site / Location Overview, Richmond Site Overview.
- **Tests:** `fleet-counts.test.ts` (new, 6): organisation grant 6 machines / 2 locations; 2 fixed machines 2 / 2, one 1 / 1; one site 3 / 1; no grants 0 / 0; the old line and lookalikes; the design pass writes placeholders. `core.test.ts`: the banner check reads the placeholders and `fleetCounts` = 4. 230 unit + E2E pass.

### D-054 Phone layout for read-only dashboards; no title or edit actions under html.imx-mobile, 10 Oct 2026 (user request, mobile design §4.4)
- **Why:** at phone widths (318–430 px) a read-only Builder dashboard (machine page, Dashboard Overview) still used the 6-column compact layout (D-040). Its columns were 40–60 px wide, so titles were cut off, values were clipped, and the Summary's MIN / AVG / MAX / NOW ran together ("296.0 307.2 317.7"). The before probe on LOCAL at 360 / 390 / 430 px found 22–29 clipped or overflowing texts on the machine page.
- **Phone layout (`render/grid.ts`):** a read-only grid narrower than `PHONE_W` = 600 px uses `phoneLayout` on `PHONE_COLS` = 2 columns. The editor never does (as with D-040).
  - **Width:** a widget of 7 or more of the 12 columns takes the full width; any other widget takes half.
  - **Height:** the stored height, with a floor from `PHONE_MIN_H`: charts, heatmap, timeline, table and alarm list 3 rows; KPI 3 (value, delta, sparkline and a two-line title); value, gauge, progress, multi-value and Summary 2. A full-width multi-value card with more than 3 values gets 3. A half-width one gets enough rows for each value at about 66 px, because its name sits above its value. Text, image, link, embed and status keep their height.
  - **Packing** is in reading order (y, then x). A full-width widget gets a row band of its own. Two half widgets that follow each other share a band, side by side, and both take the taller one's height. A half widget with no partner (the next widget is full width, or it is the last) is drawn full width. So there are no overlaps and no holes, and a phone shows the widgets in the desktop's order.
  - Additions to the spec ("otherwise half"): the equal heights in a pair and the full-width lone tile. Both avoid empty holes on a 2-column page.
- **Switching:** the mode switches on resize (ResizeObserver, as for D-040). The view now carries heights as well as positions, so `place`, `setHeight` and the size-change check use the shown height. On a mode change the boxes' `data-w/h` are updated too. The stored layout is never changed.
- **Phone tile CSS (`GRID_CSS`, only under `.dbb-phone`, the class the grid host gets in phone mode):**
  - Card titles wrap to up to three lines (then an ellipsis).
  - Value text scales to the tile (`min(card value size, 15cqi)`, with `.dbb-gi` as an inline-size container), and the unit can wrap below the number.
  - The Summary is a 2×2 grid, and its values are limited to their cell (`max-width:100%`). The run-together bug came from `align-items:flex-start`, which let a value take its full width despite `overflow:hidden`.
  - Multi-value values never shrink. In a tile narrower than 220 px (container query), each name (up to two lines) sits above its value.
  - Desktop and the 6-column compact mode are unchanged.
- **Renderer header (`entries/renderer.ts`):**
  - The D-038 title condition becomes `(#imx-menu-root || html.imx-menu-shift) && !html.imx-mobile`. On a phone the app's shell bar names the machine, and the side menu's 64 px banner styling is keyed on `imx-menu-shift`, which the phone shell never sets.
  - The header line wraps (crumb on its own line, then status, time window, "Updated") under `html.imx-mobile` and below 600 px, so it no longer runs off the side.
- **Edit actions (`entries/common.ts`):** `publishActions` publishes nothing and `currentActions()` returns null while `html.imx-mobile` is set (`isMobileApp()`). So neither a menu that reads `window.__imexDbbActions` nor the headless `IMEX_DBB.actions()` offers editing on a phone, even if the class arrives after the renderer published.
- **Tests:**
  - `widgets/test/phone.test.ts` (new, 8): 2 columns and the w ≥ 7 rule; reading order, no overlaps and no holes on the machine page's layout; unsorted input with gaps; the minimum heights; pairs and lone tiles; empty and single-widget dashboards; a random 40-widget dashboard; the constants. 238 unit tests pass.
  - E2E (3 new): phone layout at 390 px and at 430 px, harness `?mobile=1` (html.imx-mobile). They check 2 columns, no overlaps, reading order, chart ≥ 3 rows, Summary 2×2, no clipped or overflowing text, no title, no edit actions, a header that fits, and the 12-column layout back after resizing to 1400 px. A third test checks that the width alone switches to the phone layout while the title and actions stay without the class, and that the editor at 520 px keeps 12 columns with the stored widths unchanged. 71 E2E pass.
- **LOCAL check (Playwright, read-only, `scratchpad/mobile/build/dbb-phone-check.mjs`):** machine and Dashboard Overview states at 360, 390 and 430 px, as akshayr+imex. Variants: the app as it is (rail + banner), with `html.imx-mobile`, and with the menu hidden to stand in for the headless mode. Before: 22–29 clipped texts per page. After: 0 clipped texts, 0 overlaps, no sideways overflow. Under imx-mobile there is no title and no edit actions.
- **Deployed** to the local ThingsBoard (build 2026-10-10T11:15:23.148Z; backup of the widget types, bundle, relay and store in `backups/2026-10-10/` first). Not on iserv-demov2 or the server tenant.
- **Not done here:** `dashboardPage(host, {readonly})` from design §4.4 (not part of this request). Dashboards are not given per-dashboard phone arrangements.

## ThingsBoard quirks found

- `GET /api/plugins/telemetry/.../values/timeseries` returns **at most 100 points** when `limit` is omitted and `agg` is NONE. The service must always pass `limit` (checked: 2,016 stored, 100 returned without a limit).
- `GET /api/tenant/assets?assetName=`, `/api/tenant/devices?deviceName=` and `/api/tenant/customers?customerTitle=` return **404** when nothing matches (not an empty page).
- `POST /api/relation` behaves as an upsert, so reruns don't duplicate relations.
- Each server-attribute write is a separate call, and the demo server takes about 0.4–0.8 s per call. A full setup run takes about 25 s.
- No HTTP 429s were seen during the 8,064-point backfill at 200 points per request and a 1 s pause.
- `GET /api/widgetType?fqn=` needs the `tenant.` prefix for tenant widgets (`fqn=tenant.imex_dbb_launcher`); the response omits `description`, so read `/api/widgetType/{id}` before an update. Dashboards reference them as `typeFullFqn: "tenant.imex_dbb_launcher"`.
- TBEL: a ternary inside a map literal (`{a: x ? 1 : 2}`) is mis-parsed (the `:` is taken as a key separator). Compute into a variable first.
- The "save attributes" node rejects `ATTRIBUTES_UPDATED` messages. A transform that feeds it must return `msgType: "POST_ATTRIBUTES_REQUEST"` and string-only metadata.
- `GET /api/user/{id}/token` lets a tenant admin get a user's token (used only to test as the sample users).
- The demo server is slow: the builder's "affected machines" preview and the renderer's refresh after an apply take 3–10 s there.
- **4.3:** `GET /api/relations/info?fromId=|toId=` is gone (500); use `GET /api/relations/info/{from|to}/{type}/{id}` (not in 4.2.1). Relations are saved at `POST /api/v2/relation`.
- A customer user with a home dashboard is redirected from `/dashboards/<id>?state=…` to `/dashboard/<id>` without the state parameter; open `/dashboard/<id>?state=…` directly.
- TBEL: `Math.max(0.0, 1)` (double and integer) fails with "argument type mismatch"; multiply by `1.0` first.
- `GET /api/plugins/telemetry/.../values/timeseries` returns values as strings unless `useStrictDataTypes=true`; re-posting them as-is would store numbers as text.
- Widget subscription API (4.3): an `alarmCount` datasource without an entity filter is not pushed when an alarm is raised (ThingsBoard only recounts now and then); with an `entityType` or `entityList` filter the new count arrives about 20 ms after the alarm. Datasource names of count datasources are replaced ("Alarms count", "Alarms count 2", …): match the results by their order.

### D-055 Machine page bar: Analyzer and Create ticket, 12 Oct 2026 (Probodh's storyboard feedback via Akshay)
- **Why:** "all actions reachable from the machine's page": the bar at the top of each machine dashboard gets the
  Analyzer with this machine selected (navigation) and Create ticket with the machine and the time window filled in;
  the user writes the subject and description.
- **Analyzer** (chart icon, tooltip "Open this machine in the Analyzer"): `openState('analytics', {selectedEquipment,
  entityName, entityLabel, key})` with NO top-level `entityId` (the Analyzer's alias is rooted at the state entity and
  stays empty for a device). Keys (`analyzerKeys()`): the properties of the widgets bound to this machine (current,
  fixed including it, siblings / nearest of its type), unique, at most 15 (the Analyzer's limit); none -> the first 6
  numeric catalogue keys. Only when the role sees the Analyzer page (`ctx.perms.page('analyzer') !== 'hidden'`).
- **Create ticket** (`UI_ICON.ticket`, a document with a plus as on the Active alerts rows): `window.imxTicket.open`
  (the app's form, App UI U-050; the AI service creates the ticket, source `machine`), description lines Machine,
  Location, Dashboard, Time window shown, Status, Created at. Hidden when `window.imxTicket` is missing or ticketing is
  switched off; disabled with a tooltip when switched on but not set up.
- **Layout:** time window, "Updated…" and the two pill buttons form one right-aligned group that wraps as a whole;
  icon only under 1100 px and on phones; inside the app the buttons take the banner's translucent look, on a dark
  preset (`.dbb-dark`) too.
- **Tests:** `widgets/test/barkeys.test.ts` (keys: bound widgets, uniqueness, 15 cap, fallback); E2E header expects
  "Updated" then the bar buttons at the right end.
- **Deploy:** all three widget types with `deploy-node.mjs --go` on LOCAL (one library, one `dbb_lib_version` stamp;
  a renderer-only push would make the launcher and listing report "older version").

### D-056 Dashboards follow the app's dark mode, 13 Oct 2026 (Akshay: "light vs dark", App UI U-051)
- With `html[data-imx-mode="dark"]` a dashboard saved with a light preset (light / ocean / sand) is drawn with the app's
  dark tokens (`APP_DARK`: `--imx-surface`, `--imx-bg`, `--imx-line`, `--imx-text` / `text2` / `muted`, `--imx-ph`) and
  gets `.dbb-dark` + `.dbb-appdark`; charts use SERIES_DARK and the existing dark rules (deltas, meters, skeletons, kit)
  apply. Its accent stays. Dark presets (slate, dark) stay as saved.
- Colours the user picked: white / light-grey page or card colours are dropped, a pastel is toned down (22 % over the
  dark surface), saturated or dark colours are kept (a red alert tile, a navy banner, with their own text colours).
  Near-black title / value / icon / rich-text colours give way to the theme text; dark saturated ones are lightened;
  light-grey borders give way to the theme line. Heatmap ramps run dark -> light on dark surfaces.
- The renderer and the builder canvas redraw on `imx-mode-changed`. The Builder editor (panels, palette, pickers,
  dialogs, chat, start screen, Open dialog), the Dashboard list and the edit menu get dark rules scoped under the
  attribute; the Theme tab says when a light theme is shown dark. Light output is identical (`cardVars(st, false)`).
- Tests: `widgets/test/darkmode.test.ts` (14); E2E light -> dark -> light switch and a dark preset kept. Deployed to
  LOCAL with `deploy-node.mjs --go` (`dbb_lib_version` 2026-10-12T20:17:03.745Z).

### D-058 Builder entries on the pages: Dashboards page buttons, machine page "Edit dashboard"; app wording, 15 Oct 2026 (product review, Tushar via Akshay)
(D-057 is the number of commit 4424679, analyzerState / phone Trend; it has no entry here.)
- **Why:** the side menu's "Dashboards" loses its sub-items "My dashboards" and "Dashboard Builder" and becomes one
  item that opens the Dashboards page (Tushar: "the dashboard builder would come from that list of dashboards and a
  new button at the top or edit button"). The "Dashboard Builder" sub-item did two things that now live on the pages.
- **Dashboards page** (`dashboardList` host mode, `IMEX_DBB.dashboardPage(host, opts)`): for editors
  (`dashboards.build`, the list's existing check) "Open Dashboard Builder" (secondary, the Builder's start screen,
  `open()`) and "New dashboard" (primary, the New dashboard dialog, `open({startNew:true})`) at the right of the search
  row, 40 px like the search, busy while the Builder loads, errors in the app's toast; icon only (aria-label + title)
  for Open Dashboard Builder under 900 px and for both under 560 px. Viewers get none. `opts.buttons`: true / false;
  absent = **unless the page around the host already has its own** (`.imx-dl` with `.imx-dl-head [data-el="new"]`):
  the App UI Dashboards page (imex_dashboards_page) already shows "Dashboard Builder" and "New dashboard" in its
  banner, so on LOCAL today the banner's buttons stay and ours are not drawn (never twice). When the App UI drops its
  banner buttons, ours appear without a Builder change. Empty state: "Choose New dashboard at the top of this page…"
  (pop-up list: "…in the edit menu…").
- **Machine page bar** (renderer `editButton` + `openBarMenu`): "Edit dashboard" (pencil `UI_ICON.edit`, `dbb-rbtn`
  pill, always the last button: DOM order = visual order, Create ticket is inserted before it) for `dashboards.build`.
  Its menu (appended to <body>, anchored right-aligned under the button, flips above / clamps to the window, max
  height): header (machine, "From: …"), the page's edit actions (the same object `publishActions` gets), the 'switch'
  group under an expandable "Show dashboard" row (the shown dashboard has a tick and aria-checked; no filled selection),
  a divider, "New dashboard", "Open Dashboard Builder" (the Builder on this machine and its dashboard, as the side
  menu's `api.open()` did). Both reload the user context (as `launcher.open`) and open the renderer's own Builder.
  Keyboard: focus on the first item, Up / Down / Home / End, Right / Left open / close "Show dashboard", Escape or
  Tab close and return the focus; outside click (mousedown / touchstart) closes; re-drawing the bar closes it.
  The key handler sits on the menu element: in the app a passive document-level keydown listener is registered
  first and ThingsBoard's zone.js then runs every document keydown listener as passive (preventDefault ignored,
  "Unable to preventDefault inside passive event listener"; arrows would scroll the page).
- **Dashboard Overview page** (`dashboard_overview`, `showStandalone`): it has a bar (title, time window); it now has
  the same right-hand group and "Edit dashboard" (Edit this dashboard, New dashboard, Open Dashboard Builder on the
  overview shown).
- **Phone:** under `html.imx-mobile` (the phone app) no button, dashboards stay view-only (D-054). At phone width in
  the desktop app the button is icon only (28 px, aria-label) like Analyzer / Create ticket, and the menu fits the
  window (8 px margins).
- **Role catalogue copy** (`core/perm.ts`, labels only, keys / sections / order unchanged, as the App UI's
  `_shared/perm.js` of today): sites "Overview", users "Users & roles", alertrules.default "Default rules",
  alertrules.custom "Custom rules", their parent "Alarm rules", action "Export alarm rules". The built-in Supervisor
  description ("… reports and alert rules.") is kept byte-identical to the App UI copy (it still says that there).
- **Wording:** the Style tab's icon tooltip "alert" -> "alarm" (`ICON_TITLE`; the stored icon name stays `alert`);
  the chat's "how the app works" text names the bar button and the Dashboards page instead of the pencil menu and the
  listing page; the renderer's empty placeholder points at the Dashboards page; the New dashboard dialog's Overview
  option "Opens from the Dashboards page". No other user-visible "alert" / "Fleet overview" in this repo.
- **Tests:** `widgets/test/perm.test.ts` (+1: the new labels, no "alert" / "Fleet overview" label). E2E (+3): the bar
  button and menu (items, Show dashboard with two applying dashboards, keyboard, outside click, toggle, switch, dark,
  New dashboard dialog, Open Dashboard Builder on the machine); phone width / imx-mobile / viewer / Dashboard Overview
  page; the Dashboards page buttons (editor, banner present, `buttons` true / false, New dashboard dialog, Builder,
  viewer). 260 unit, 76 E2E pass.
- **LOCAL** (deploy-node --go, backup `backups/2026-10-15/` first; `dbb_lib_version` written by the deploy), checked in
  Chromium as akshayr+imex, light and dark: Dashboards page (banner buttons, no duplicates; ours with the banner
  buttons removed in the DOM only), New dashboard dialog opened and cancelled, Blower 3's "Edit dashboard" menu (Build a
  dashboard for this machine, Alarm thresholds…, New dashboard, Open Dashboard Builder), arrows / Escape / outside
  click, the Dashboard Overview page's menu, 390 px. Nothing saved. Not on the server.

### D-059 Licence enforcement: builder / builder.ai gates and the monthly AI quota; role catalogue synced, 16 Oct 2026 (Control Centre CC-008, Akshay via the coordinator)
- **Why:** "every setting in the Control Centre works on the instance". The licence the side menu verifies
  (`window.__imexLicence`) switches the Builder (`builder`) and its chat (`builder.ai`) on and off, and caps the LLM
  calls per month (`limits.llmCallsPerMonth`, warn at 80 %, refuse at 100 %, every source metered: Control Centre
  DESIGN.md section 10.3 / 10.4).
- **`core/licence.ts` (new):** reads `window.__imexLicence` defensively (no API on the page, no `has`, or a `has` that
  throws = allowed; before evaluation the side menu answers true and fires `imx-licence-changed` once it knows).
  `licHas`, `builderLicensed`, `chatLicensed` (builder AND builder.ai), `mayBuild(ctx)` = role `dashboards.build` AND
  licence; `onLicenceChange(probe, cb)` calls back only when the probed value changed (the event fires on every
  evaluation, mostly without a change, so nothing is redrawn then). Quota: `llmLimit` (`limits`, else
  `status.payload.limits`; missing / 0 = no limit), `monthStartUtc`, `llmVerdict` (mirror of `llm_verdict` in the
  shared `imex_licence.py`: block "Monthly AI limit reached (N of M) — contact your administrator", warn
  "N of M AI requests used this month"), `llmCountPath` (the COUNT request of 10.4: five keys, one bucket from the
  month start, `limit=1`), `sumCounts`, `llmCheck` (no limit = no request; asset or count unreadable = allowed),
  `llmRecord(source, n)` (n points of value 1, 1 ms apart, on System Configuration: `agg=COUNT` counts points, so one
  point with value 2 would count once), `systemConfigId` (the side menu's `__imexApp.asset`, else the asset named
  "System Configuration"), `countingTransport` (counts relay requests that answered = provider calls).
- **builder:** the machine page bar's "Edit dashboard" and the published edit actions (renderer `showDevice`,
  `showStandalone`), the launcher's `open` / `isEditor()` / pencil menu, the Dashboard list's Edit, machine-type
  dashboards and the page's New / Open Dashboard Builder, and `openBuilder` need the licence too. Viewing (machine
  page, Dashboard Overview, the list's Open) is core and unchanged. The renderer reloads and a list drawn on a page
  redraws when the licence switches the Builder; the headless API passes the role alone to the list
  (`roleEditor`), which applies the licence itself. An open Builder whose licence goes says so in its banner
  ("Building dashboards is not included in this licence. Changes can't be saved; close the Dashboard Builder.") and
  Save refuses.
- **builder.ai:** `Builder.chatOn()` = the host setting `chatEnabled` AND the licence: Chat tab, "Describe it in chat"
  (machine empty state and start screen); an open Chat tab falls back to Dashboard / Widget on the event; a turn sent
  meanwhile says "The chat assistant is not included in this licence." Before every turn (not the local "where"
  apply or "undo") the quota is read fresh: at 100 % the refusal is the reply and nothing is written for the relay; from
  80 % a note (`.dbb-banner warn` / `err`, `.dbb-chat-quota`) sits above the input (read when the Chat tab opens,
  reused for a minute, updated by the turn's own calls). After the turn (also a failed one) `llm_builder` gets one
  point per provider call that answered: `chatTurn` makes 1–2 requests, the relay transport retries once on
  overload; the counting wraps the retrying transport, so a failed first try is not counted, its answered retry is.
- **Role catalogue (`core/perm.ts`)** = the App UI's `_shared/perm.js` of today: rows `spc` (MONITOR), `energy`,
  `value` (INSIGHTS), `alertrules.grouping` ("Alarm grouping", ADMIN, parent Alarm rules, state `alarm_grouping`,
  HVF) and `licence` (ADMIN); the Supervisor template sets `alertrules.grouping` to view. `perm-vectors.json` was
  already synced; `perm.test.ts` green again.
- **Tests:** `widgets/test/licence.test.ts` (new, 16: gates without / with / throwing API, mayBuild, change-only
  callbacks, limit sources, month start, verdict thresholds incl. small limits, COUNT path, sums, points, check
  without limit / warn / block / failed read, metering body, lookup by name, counting transport). 276 unit, E2E all
  pass (the harness has no licence API: unchanged behaviour).
- **LOCAL** (backup `backups/2026-10-16/`, deploy-node --go): real licence (ITHENA-LOCAL, all on, 2000 calls): Blower 3
  "Edit dashboard" → Open Dashboard Builder → Chat tab; one real turn ("Add a value tile for the current power")
  answered, the customer user's `llm_builder` point landed on System Configuration (COUNT 1 this month); nothing saved.
  Stubbed `has()` + `imx-licence-changed` in the page: builder.ai off → Chat tab and tile gone with the Builder open;
  builder off → banner in the open Builder, after closing no "Edit dashboard", dashboard still shown, `isEditor()`
  false, the list without Edit / machine types / buttons, back on → all return. COUNT answered in the browser with
  1700 (warn note, light + dark) and 2000 (note + refusal reply, no write). Licence not changed. Not on the server.
- **Left to the App UI:** its Dashboards page banner buttons ("New dashboard" / "Dashboard Builder") follow the role only
  (`imex_dashboards_page` `buttons()`), and the side menu's LIC_STATE still gates `dashboards` / `dashboard_overview`
  on `builder` (the viewer is core, DESIGN 10.3).

### D-060 Role catalogue: built-in roles follow pages added after they were saved (S14), 16 Oct 2026 (App UI U-059, coordinator)
- perm.ts mirrors the App UI perm.js change: BASE_KEYS = the 16 pages of the first catalogue; a stored
  built-in role gets that built-in's default level for any later page it has no stored level for (a
  stored level, Hidden included, still wins); custom roles keep new pages hidden and newKeys(role) lists
  them for the role editor. Vectors byte-identical with App UI tests/perm-vectors.json.

### D-061 Machine page: a real Time window picker (H3), the app's date format (M2), tiles that fit (M10), Create ticket for view-only roles (A-046), 16 Oct 2026 (usability round 5, coordinator for Akshay)
- **Why (audit H3):** the bar said "Time window · Last 1 hour" while the trend showed 4 h (the card's own stored range),
  and the pill looked clickable but did nothing. **M2:** five date formats incl. numeric D/M ("16/10/2026, 4:57:07 AM"
  in chart tooltips). **M10:** the LOCAL Compressor dashboard had a 1-column "Alert Status" tile reading "Norm",
  "Compressor Loaded H…", and both Alarm Status and Alert Status. **A-046:** the ticket service now refuses view-only
  roles (403 "Your role can view only"); the bar's Create ticket must not lead there.
- **Time window picker** (`entries/timepicker.ts` new, `core/viewwindow.ts` new, `entries/renderer.ts`): the pill is a
  button; its menu (the bar menu's look, `.dbb-rmenu.dbb-twmenu`): Dashboard default (named) · Last hour / 4 / 8 / 24
  hours · Current shift / Previous shift (each with the shift it shows, from `core/shifts.ts calendarFor` = the same
  imexShifts chain the App UI's shift directory reads; greyed out with the reason when none) · Custom… (month
  calendar, Monday first, start / end day, free-typed times "6:30 am" / "18:30" shown back in the app clock; 5 min to
  7 days, start within a year; the presets make way for the calendar so it fits 768 px). Labels = the app's preset
  words (imxShell.rangePresets: "Last hour", "Last 4 hours" …; 8 h added, the Builder's longest stored range).
  The choice is kept per user and page in localStorage (`dbb-tw:<userId>:<deviceId>` or `:d:<dashboardId>`), survives a
  reload, and "Dashboard default" forgets it. No choice = the dashboard's window, as before.
- **Truthful label:** with a choice EVERY card follows it (`RenderEnv.view` overrides the dashboard's and the card's own
  range; Grid.setEnv redraws in place). Without one, a time-based card with its own stored range shows a chip in its
  title row ("4 h", tooltip: its window and how to show every card for the same period) and the pill's tooltip counts
  them (`ownWindowCards`). The pill's value is outlined when it is the viewer's choice. Previous shift reads "Previous
  shift · Night · 6:00 PM–6:00 AM". The pill's tooltip is put away while its menu is open.
- **Values follow too:** a window that has ended (previous shift, a past custom period) shows the last value before its
  end in value / gauge / status / progress / KPI / multi-value / table tiles and Summary's "At end" cell
  (`api.latestAt`: agg NONE, DESC, limit 1 per key, 30 days back, 5 min cache); sub-lines show the reading time
  ("15 Oct, 1:59 PM") instead of "9s ago"; status Offline is judged at the window end; the bar says "Not live · ended
  15 Oct, 2:00 PM" instead of "Updated …". KPI comparison text follows the window ("vs 8 h ago", "vs the window start").
  So no card type is left that cannot follow; text-widget {{key}} placeholders stay live values (as before).
  Note: a dashboard saved with the Previous shift range now shows end-of-shift values in its value tiles (was: live).
- **Longer windows:** raw reads (state donut / timeline) page `rawLimit` = max(5000, span / 8 s) ≤ 100 000; bar charts
  over 2 days group per day; heatmap labels add the day over 36 h. With a choice the safety redraw is every 60 s
  (pushes still redraw windows that end now).
- **Analyzer button carries the window:** `imxFrom` / `imxTo` (ms) of the window shown at click time (rolling windows
  resolved then), with the existing selectedEquipment + key list, never a top-level entityId. LOCAL: Last 8 hours →
  Analyzer on Compressor 1, 3:00 AM–11:00 AM (8.00 h).
- **Create ticket (A-046):** `mayWrite(ctx)` = tenant admin or a role with at least one page at Full (the AI pages'
  AIML.canWrite / the service's can_write). Otherwise the button is shown locked (lock icon, aria-disabled, tooltip
  "Your role can view only") and opens nothing.
- **Dates (M2, `core/datefmt.ts` new):** `imxShell.fmt` when the page has it (feature-detected), else a TypeScript copy
  with the same output: "16 Oct 2026, 4:57 AM", short "16 Oct, 4:57 AM", 12 / 24 h from the app clock
  (imxShell.hour12 → __imxClockFns → browser). Used by chart axes (`theme.fmtTime` → `datefmt.axis`), line / timeline /
  heatmap tooltips, bar labels, the alarm list, text {{date}} / {{time}}, shift texts, the ticket text, the "Newest data
  point" tooltip, the Builder's Open dialog and Version history, the start screen / Dashboard list dates (were numeric).
- **Tiles that fit (M10):** `render/widgets.ts fitValue` after every draw: a value / KPI / progress value or status pill
  wider than its tile is drawn smaller (≥ 12 px; pill ≥ 10 px), else cut with an ellipsis; the full value is its
  tooltip; card titles always carry their full text as tooltip. Below 60 % of its size or cut = `dbb-fit` event → the
  Builder's canvas box gets an amber warning badge and the Widget tab a note ("… Make the tile wider.", `fitWarning`).
- **LOCAL data (M10):** "Compressor dashboard" (`dbb_d_dmul0xrqjowcwg`, v18 → v19, the previous version in its Version
  history; backup `backups/2026-10-16/dbb_d_dmul0xrqjowcwg.before-d061.json`): the 1-column "Alert Status" tile removed,
  Parameter Overview = Alarm Status, Load Status, Run Status (one alarm status), new layout (KPI 3 / Summary 6 / Loaded
  Hours 3; gauges 3 + 3 / Multi-value 6; Parameter Overview 3 / trend 6 / Inlet Air Temperature 3). Script
  `scratch/r5/fix-compressor.mjs` (git-ignored). The trend keeps its own 4 h (now marked "4 h").
- **Tests:** `widgets/test/viewwindow.test.ts` (new, 23: datefmt fallback + shell delegation, presets / labels / windows /
  ended / custom checks / storage, parseTime, pill words, own-window count, mayWrite, latestAt, rawLimit). 300 unit.
  E2E +2 (picker: menu items, shift rows, choice + chip, kept after reload, custom period, refused period, default
  again; tiles: shrink / tooltip / Builder badge + note). Deployed to LOCAL (deploy-node --go, backups
  `backups/2026-10-16/d061/`); verified on Compressor 1 at 1440×900 and 1366×768, light and dark, admin and viewer
  (screens: App UI repo `screens/round3/dbb-r5/`). Not on the server.

### D-062 Machine-page Analyzer button follows the analyzer licence, 16 Oct 2026 (E2E licence proof, coordinator)
- The bar's "Analyzer" button needed only the role; the end-to-end licence test found it still shown with the
  analyzer module unlicensed (its target route was refused by the side menu). It now also needs
  licHas('analyzer'); the phone dashboard's Trend button (state 'trend') stays core.

### D-063 "?" Help for this page on the machine page bar and the Dashboard Overview bar, 16 Oct 2026 (coordinator, Akshay's "finish everything ? related work")
- **Why:** the App UI put a "?" (Help for this page) on every page banner (U-062 page header, U-066 banner pages); the
  two banners this repo draws (the renderer's machine bar and the bar of a dashboard opened from Dashboards) had none.
- **What** (`entries/renderer.ts`): `helpButton(fallback)` adds `.dbb-rhelp` as the last item of the bar, after the
  time window / Updated / Analyzer / Create ticket / Edit dashboard group: the App UI page header's button (36 × 36,
  radius 10, the same 18 px "?" glyph, `data-imx-tip` + aria-label "Help for this page"); on the app's dark banner
  (html.imx-menu-shift) the page header's colours (rgba(219,229,245,.82), hover rgba(255,255,255,.12) / white, focus
  ring rgba(255,255,255,.7)) in light and dark mode alike; outside the app the bar's own tokens. Click: as the App UI
  (`imxHelpButton`): `window.__imxNav = {at, to:'help'}`, page bar key 'nav' (imx-progress, max 15 s; the next page's
  side menu settles it), `openState('help', {helpFrom: <current state id>}, false)`. `helpFrom(tbCtx, fallback)`
  (exported): the current state id (fallback 'machine' / 'dashboard_overview' when it cannot be read); null = no "?"
  when the dashboard has no 'help' state (an unreadable state list counts as no) or on the Help page. Not on a phone
  (html.imx-mobile; also hidden by CSS). Not on the no-access / error / placeholder headers.
- **Layout:** the existing buttons are unchanged (icon-only at ≤ 1100 px as before). The machine bar was already two rows
  in the app at 1100 / 1366 / 1440 (title, path, status; then the time window group); the "?" ends the second row.
  The Dashboard Overview bar stays one row. No overflow at any of the three widths (measured).
- **Help mapping (App UI, not changed here):** helpFrom 'dashboard_overview' → topic Dashboards (find / read / kinds /
  edit / machine page / machine bar guides first: right). helpFrom 'machine' → topic Machines (states listing +
  machine): its first six guides are about the machine LIST (find, cards, Analyzer trend, views, board, line); the
  machine page's own guides (dashboards-read, dashboards-machine-time-window, dashboards-machine-bar,
  dashboards-machine-page, machines-open) are not offered first. Needs a per-state choice in the Help content (coordinator).
- **Tests:** `widgets/test/barkeys.test.ts` +3 (helpFrom: names the state, fallback, null without Help / unreadable /
  on Help) = 303 unit. E2E +1 (harness `?help=1`: states list with 'help' + 'analytics', `window.__stateParams`):
  36 × 36 / 18 px / last / tooltip / banner colour / right of every item, no overflow at 1440 and 1100 (buttons still
  icon-only), click → state 'help' {helpFrom:'machine'}; Dashboard Overview from the list → {helpFrom:
  'dashboard_overview'}; none without a Help state; none on a phone. Full suite: 79 scenarios, all passed; typecheck clean.
- **LOCAL:** deployed (deploy-node --go; backups `backups/2026-10-16/d063/`), dbb_lib_version 2026-10-16T10:20:09.310Z.
  Checked with `scratch/d063-check.mjs` (read-only) on Compressor 1 and "All Plants Across the Globe" opened from the
  Dashboards list, light + dark, 1440×900 / 1366×768 / 1100×800: tooltip "Help for this page"; the click lands on Help
  with "Help for the page you were on: Dashboards" / "Machines". Not on the server.

### D-065 "All <type> machines you manage" follows machines added later, 16 Oct 2026 (Akshay, round 6 S4; App UI U-072 bug c)
- Problem: for a user whose access does not cover the whole organisation, Apply › "All <type> machines you manage" wrote a
  device-level `dbb_assign` on every same-type machine the user saw: a fixed list. A machine added later got no machine
  page (CONFIG_AUDIT §4 bug 9, `builder.ts` apply dialog).
- Now (`store.ts`): target `{ type: 'managed', profile }` resolved by type at view time as far as the access allows
  (`store.managedPlan`): a location assignment `dbb_assign[profile]` on every location the user holds in full
  (`ctx.allRoots`, 'all' grants; nearest location wins as before, so a machine added under it follows, also where no
  machine of the type exists yet), and a device-level linked assignment only on machines granted one by one (fixed
  grants: a machine added later is not in that user's access). Whole-organisation access keeps the customer-wide
  assignment. The dialog says "and machines added later" when at least one location is held in full.
- Preview: a managed location already showing another dashboard for the type asks "Replace existing assignment"
  (first one named, "and N more"); a machine under a managed location keeps its own device-level dashboard, or the one
  of a closer location (listed as keeping their own), exactly as location assignments always behaved. Behaviour change
  vs the fixed list: such machines are no longer overwritten (same rule as customer-wide since D-017).
- Migration: `scripts/migrate-managed-assign.mjs` (dry run; `--go` writes after a backup to `backups/<date>/`;
  `--server` only on Akshay's go-ahead). Recognises a fixed list (2+ linked device assignments with the same dashboard,
  `by` and `at`, one machine type), finds the assigner by display name, and per location they hold in full where every
  machine of the type that existed at the Apply is in the list (and no other dashboard is assigned there): writes the
  location assignment, removes the list's device assignments under it, bumps `dbb_assign_rev`. LOCAL dry run 16 Oct:
  5 device assignments, no fixed list.
- Role core: catalogue row `alertrules.templates` (App U-072 Notification templates) added to `perm.ts`; vectors copied.
- Tests: `widgets/test/managed-assign.test.ts` (plan, apply + a machine added later, empty location, preview, role);
  all 308 pass; `npm run build:widgets` built (not deployed: phase 1).

### D-064 Machine model: ONE machine status, names and units from the app's Sites & machines, no guessed units or icons, 16 Oct 2026 (Akshay, round 6 stream S1; App UI U-070)
- **Why:** the machine page pill and the Map / Listing cards read only `runStatus` (the demo sends `Run_Status`), so a
  stopped machine showed Running; "Offline" came after 5 min (15 everywhere else); units were guessed from key
  suffixes (`_f` -> °F) and type icons from type names (compressor, blower, dryer, weather). Akshay: one status
  everywhere, nothing hard-coded, a machine-types-and-values editor used by the app, Builder and Reports.
- **What:** `core/machine.ts`, a port of the App UI's widgets/_shared/machine.js (status, value, overlay, look; the
  attribute `imexMachineModel` of System Configuration, read with the user context and kept a minute,
  `api.systemConfigMachineModel`). The status pill (`entries/renderer.ts`), the Map / Listing cards
  (`entries/listing.ts`) and the status widget for a type's status tag without its own rules (`render/widgets.ts`)
  use it: the type's tag through its map, its words and colours, "No data" after the type's No-data time.
  `ctx.profileKeys` is the catalogue with the model laid over it (names, units, decimals win; hidden keys left out;
  the model's order first). `guessKey` names a key but no longer guesses its unit; `typeIcon` = the type's icon chosen
  on the app (else the neutral factory icon); the unit icons no longer know cfm / inH2O. Neutral placeholders in the
  Builder ("e.g. Line 1 overview", the chat example, the Nearest-machine hint) and in the chat system prompt.
- **Tests:** `widgets/test/machine.test.ts` (the App UI's `machine-vectors.json`, byte for byte, + overlay, look,
  load) +9; `livekeys.test.ts` (no unit guess); `load.test.ts` (the first context load also reads the model: 10 calls,
  9 within the minute). All 317 pass; typecheck clean; E2E 79 scenarios all passed (status regexes accept the model's
  words). `npm run build:widgets` built.
- **LOCAL:** deployed 16 Oct (deploy-node --go, dbb_lib_version 2026-10-16T14:13:54Z, the whole working tree after tsc and 313 unit tests). Checked: Compressor 1 machine page pill "Running" from the model (App UI screens/round6/s1/builder-machine-page.png). Supervisor template: Sites & machines at View (perm.ts). Not on the server.

### D-066 The chat relay checks the licence and the AI quota and meters every call itself, 16 Oct 2026 (Akshay, round 6 stream S2; App UI U-071, Control Centre CC-013)
LICENCE_REVIEW #5: the chat relay rule chain checked neither licence nor quota (any user could write `dbb_chat_req`
directly for unlimited LLM calls), the counter was customer-deletable telemetry on "System Configuration", and the
metering was a browser call after the turn.
- **Gate in the chain** (`widgets/deploy/deploy-browser.js`, nodes 10-12, before "Read LLM settings"): the store's
  customer attributes `imexLicenceStatus` (its `parsed` licence as the server keeper read it), `imexLicenceBinding` and
  `imexAiUsage` → TBEL "Licence and quota": mode active / grace (server time; suspended, expired, other instance, no
  licence = refused; `dev-open` binding = allowed), features `builder` + `builder.ai` + `genAi`, this month's count
  below `llmCallsPerMonth`. Refusals go to the Error reply: "The chat assistant is not included in this installation's
  licence…" / "Monthly AI limit reached (N of M) — contact your administrator". Enforcement by default: no licence =
  no chat.
- **Meter in the chain** (nodes 13-16): every parsed reply (= one provider call that answered) → one `llm_builder`
  point on the tenant-only asset "iMEX Keeper" (server time), then the licence keeper chain recounts the month
  (`imexAiUsage`) when it exists (looked up by name at deploy).
- **Browser:** `core/licence.ts` no longer meters (`llmRecord`, `systemConfigId`, the COUNT path removed); `llmCheck`
  only builds the note from the side menu's server count (`window.__imexLicence.usage.llm`). No debug on any chain node.
- Tests: `test/licence.test.ts` (the note from the server count, no browser metering); `widgets/deploy/relay/gate-selftest.mjs`
  runs the gate against LOCAL's script engine (11 cases: licensed, quota, last month, features, suspended, grace,
  expired, other instance, no licence, dev-open); `export-scripts.mjs` also writes `licence-quota-gate.tbel`. npm test 313
  pass, tsc clean, build OK. Not deployed (phase 1): deploy after App UI `scripts/relay.mjs --install` (the keeper
  chain) and the migration.

### D-067 Regional formats (number style, week start) from imexAppConfig.formats (S5, U-073), 16 Oct 2026 (Akshay via the coordinator; App UI spec docs/design/FORMATS_OEE_SPEC.md A.3 / A.4)
The app now stores `imexAppConfig.formats = { locale, date, number, weekStart }` (Configuration › Look & feel ›
Regional formats) and its shell formats with it (`imxShell.fmt.number / percent / weekStart`, dates in the date style).
The Builder follows the same key.
- **New `core/regional.ts`**: reads the formats as the shell does (`window.__imxFormats` preview →
  `window.__imexApp.config.formats` → localStorage `imx-app-config`.formats, read at most once a second → defaults
  dmon / comma-dot / Monday); `number` / `percent` / `weekStart` delegate to `imxShell.fmt` when present, else a
  TypeScript copy of the shell's `fmtNumber` (half away from zero via the exponent trick, minus dropped when it rounds
  to zero, groups from 4 digits, Indian 12,34,567, U+202F for the space styles, ASCII '-').
- **Numbers**: `render/theme.ts` `fmtNum` (the one number helper of charts, tiles, tooltips, the listing) writes its
  fixed decimals in the app's number style instead of `toLocaleString(undefined)` (the browser's locale). Non-number
  rules unchanged.
- **Week start**: the time-window calendar (`entries/timepicker.ts`) starts on the app's first day (headers and the
  blanks before day 1 rotate: `weekdayHeaders`, `leadDays`); was fixed Monday.
- **Dates without the shell**: `core/datefmt.ts`'s own copy now also writes the date style (`16/10/2026`,
  `16.10.2026`, `16-10-2026`, `10/16/2026`, `2026-10-16` with a space before the time); `FmtOpts.formats` overrides per
  call. With the shell nothing changes (it already follows the style).
- Contract: `widgets/test/format-vectors.json` is a byte-identical copy of the App UI's `tests/format-vectors.json`;
  `widgets/test/regional.test.ts` runs its numbers, percents and dates cases (as override and as page config), the
  source order, the shell delegation, `fmtNum` and the calendar helpers.
- Not changed: exports keep machine-readable values; chart axis tick widths follow the formatted text.
- Phase 2 (16 Oct): `npx tsc --noEmit` clean, `vitest` 364/364 (whole tree, other streams' changes included),
  `build:widgets` + `deploy-node.mjs --go` on LOCAL (dbb_lib_version 2026-10-16T14:23:52.253Z). LOCAL's app admin
  covers the whole organisation (customer-wide path, unchanged); the "you manage" path is covered by the unit tests
  only (no site-scoped admin with applyMany on LOCAL).

### D-068 Playbooks: role rows mirrored, "Create playbook" on the machine page bar, 17 Oct 2026 (Playbooks integration round, coordinator for Akshay; App UI U-082 / U-083)
- **Role catalogue** (`core/perm.ts`, mirror of the App UI's widgets/_shared/perm.js): page `playbooks` (MONITOR, state
  'playbooks', H/V/F; actions playbooks.run, playbooks.write, playbooks.edit, playbooks.approve, playbooks.pause,
  playbooks.resume) and `machinecontrol` (ADMIN, state 'machine_control'; actions playbooks.configure,
  playbooks.automatic). Templates as the app: Supervisor Machine control View + run / write / approve / pause;
  Operator Playbooks View + run. `widgets/test/perm-vectors.json` is byte-identical to the App UI's
  `tests/perm-vectors.json` (checked 17 Oct). Fix: the hoisted Supervisor action map widened `true` to `boolean` and
  failed `tsc` (TS2345 at TEMPLATES); typed `Record<string, true>`.
- **"Create playbook"** on the machine page bar (`entries/renderer.ts` `barActions`, class `dbb-rbtn dbb-rpb`): the
  bar's pill button (same look as Analyzer / Create ticket, light + dark, the app's dark banner colours, icon only under
  1100 px), the App UI side menu's Playbooks icon (`UI_ICON.playbook`), tooltip (`data-imx-tip` + title + aria-label)
  "Create a playbook for this machine". Order: Analyzer, Create ticket, Create playbook, Edit dashboard, "?". Shown
  only when `playbookTarget()` (exported, pure) allows all three: the role's action `playbooks.edit` (`ctx.perms.can`,
  as dashboards.build), the licence feature `playbooks` (`licHas`, as the Analyzer, D-062: no licence API on the page =
  allowed, the side menu's pending answer = allowed until it knows) and a `playbooks` state on the dashboard (an
  unreadable state list = no, as for Help). Not on a phone (html.imx-mobile) and not on the Dashboard Overview bar.
- **Click:** `goPage('playbooks', { tab: 'playbooks', newFor: { machineId: <device id> } })` = the Active alarms page's
  "Respond with a playbook" (U-083) without an alarm type; the Playbooks page opens its editor with a new playbook on
  that machine. `goPage` is the "?" button's navigation (D-063: page bar key 'nav' + `window.__imxNav`), now shared.
- **Licence changes:** the renderer redraws when the side menu's answer for builder, analyzer or playbooks changes
  (was builder only; so a licence that turns out to lack the feature removes the buttons).
- **Tests:** `widgets/test/barkeys.test.ts` +4 (`playbookTarget`: params; playbooks.edit needed, run / write / approve
  not enough, Admin yes, Viewer / Supervisor / Operator templates no; licence; state + machine). 368 unit pass, tsc
  clean, E2E 79 scenarios all passed (no new E2E scenario: the harness has no Playbooks page; covered on LOCAL).
- **LOCAL:** deployed 17 Oct (`deploy-node.mjs --go`, dbb_lib_version 2026-10-17T14:58:20.592Z; backup
  `backups/2026-10-17/d068/`). Checked with `scratch/d068-check.mjs` (read-only) on Compressor 1, light + dark,
  1440×900 and 1366×768: one bar row of buttons, no overflow, tooltip shown; the click lands on Playbooks with
  {tab:'playbooks', newFor:{machineId}} and the editor's When card reads "on: Compressor 1" (Compressor 1 ticked under
  Machines). Viewer (viewer+imex): no button. Screens: App UI `screens/round3/pb-integ/builder/`. Not on the server.

### D-069 Builder: live feedback while a card is moved or resized, 18 Oct 2026 (Round 7 W2, Akshay)
Akshay: moving or resizing a card in the dashboard editor applied correctly on release, but nothing moved while the
button was held, so the page felt laggy.
- **Cause:** `Grid.wireDrag` placed the box with `place(box, cur)`, and `place()` draws `this.rect(w)`, which since the
  compact / phone views (D-040, D-054) reads the stored cells from the view map by widget id. The new cells were
  computed and stored on release, but never drawn while held. Reproduced on LOCAL before the change (box style
  unchanged mid-drag, class `dragging` set).
- **Now (render/grid.ts), mouse, pen and touch:**
  - the card follows the pointer to the pixel, lifted (shadow, accent ring, opacity .9); a move uses a
    translate3d on the box, a resize its width and height; kept inside the 12 columns, 1 cell to MAX_DRAG_H (20) rows;
  - the cells it lands on are tinted and outlined (`.dbb-gdrop`, a CSS grid of one tile per cell);
  - the other cards move to where they will end up (the same `resolveCollisions` as on release, with the boxes' .15 s
    transitions), so what is shown is what you get; the canvas grows below the lowest card while held;
  - resizing shows the cells it lands on as "4 × 2" (columns × rows; aria "4 columns wide, 2 rows high") in a pill
    next to the corner handle (`.dbb-gsize`);
  - **Esc** cancels (window keydown, capture phase, so the Builder's Esc does not close the editor; Delete / Backspace /
    Ctrl+Z / Ctrl+Y are swallowed while held); pointercancel and lostpointercapture cancel too; nothing is stored, no
    undo step;
  - on release the card glides from the pointer to its cells (left / top / width / height / transform transitions);
    if the cells changed, `onChange` gets the resolved layout as before;
  - near the top or bottom edge of the canvas pane it scrolls (after 4 px of travel), and the scroll counts as travel.
- **Performance:** pointer events only record the position; one requestAnimationFrame per frame writes styles. The
  only layout read in a frame is the scroll pane's scrollTop, first, before any write; the pane's box is read once at
  pointerdown. The drop outline, readout and pushed cards are redrawn only when the snapped cells change. A grid
  redraw or reflow while a card is held (live data, fit warning, width change) re-applies the drag on the next frame;
  if the held card's box is gone the drag cancels.
- **Touch:** `touch-action:none` on the move bar and the resize corner (the page does not pan under a finger), the
  context menu is blocked on the handle while held, and on coarse pointers the resize corner is 28 px.
- **Light / dark:** colours from the theme variables (--accent); `.dbb-dark` gets a deeper shadow and stronger tiles.
- **New exports:** `dragFrame(kind, rect, dx, dy, colW)` (pure: px frame + snapped cells; the snapping rule is the
  pre-D-069 one) and `sizeLabel`, `MAX_DRAG_H`.
- **Tests:** `widgets/test/grid-drag.test.ts` (8: move / resize frames, clamps, rounding, readout). E2E +1 scenario
  "D-069 live feedback while the pointer is held": mid-move the card is at the pointer (not snapped), the drop cells
  sit on the snapped cells, the card underneath is pushed down, nothing stored; Esc restores and keeps the editor
  open, release after Esc changes nothing and adds no undo step; mid-resize the size follows the pointer, the readout
  matches the drop cells and is what is stored; a touch move (CDP touch events) follows the finger and stores.
- **Results (18 Oct):** `npx tsc --noEmit` clean; vitest 376/376 (25 files); E2E 80/80 all passed; `build:widgets`;
  `deploy-node.mjs --go` on LOCAL (dbb_lib_version 2026-10-17T20:08:59.699Z UTC; backup `backups/2026-10-18/d069/`,
  check-tb.mjs --backup + the old grid.ts). Checked on LOCAL with `scratch/d069-local.mjs` (Compressor 1 dashboard,
  akshayr+imex, 1440×900, light + dark; nothing saved): before the change the card's style was unchanged mid-drag
  (`scratch/d069/before/`); after, mid-move the card is at the pointer with the drop cells and the pushed cards,
  mid-resize "5 × 4" / "8 × 4", Esc puts everything back and keeps the editor open (`scratch/d069/after/`). Frame
  timing while held (rAF recorder, 90 pointer moves): median 16.7 ms, p95 16.7 ms, max 16.8 ms, 0 frames over 20 ms.
  Not on the server.
- Follow-up (18 Oct 2026, App UI round 7 integration): `widgets/src/core/perm.ts` mirrors the role catalogue row `crew`
  (Settings › Crew, Supervisor template Full, App U-089) and the `sitesmachines` row's label "Machine settings" / action
  text "Change site details (address, time zone, map position)" (App U-088; key, state and action id unchanged);
  `widgets/test/perm-vectors.json` copied again (byte-identical). vitest 376 pass, tsc clean, e2e 13 pass; deployed on
  LOCAL (`deploy-node --go`).

### D-070 Chat relay follows the application's AI switches; no LLM key outside DBBLLM-CONFIG, 18 Oct 2026 (Round 8 Y6, Akshay; App UI U-097)
Akshay: one master switch and one switch per feature on Configuration › General › "AI (LLM) usage", and only one copy
of the key in the whole application. Spec: App UI `docs/design/LLM_USAGE_SPEC.md`.
- **Chain "DBB Chat relay (POC)"** (`widgets/deploy/deploy-browser.js`, `DBB_CHAT_CHAIN`): after "Is chat request" a
  new node "Read AI switches" (related attributes, relation store --UsesAppConfig--> the app's configuration asset
  "System Configuration", `imexLlm` → metadata `llmSw`); a Failure (no relation / no asset) goes through "AI switches
  unreadable" (`llmSwErr`). The gate script decides before the licence and quota (D-066): unreadable / not an object →
  `AI_SW`; master not exactly true or `features.builder` exactly false → `AI_OFF`; attribute missing = not migrated = on.
  A switch that is off wins over the licence reasons. `relay/error-reply.tbel` words them: "AI (LLM) use is switched
  off for the Dashboard builder chat. An administrator can switch it on in Configuration › General › AI (LLM) usage." /
  "The chat could not read the AI switches of the application, so it stays off."
- **Deploy:** `DBB_DEPLOY` links the store to `appConfigName` ("System Configuration") with `UsesAppConfig` (a note when
  the asset is missing). `deploy-node.mjs --chain-only [--go]` (LOCAL) rewrites only the chain and the relation;
  server mode (`--target=server`) adds the relation with `--go` (`chat-chain-server.mjs`, after the chain, so a failed
  save leaves nothing half done). Self-tests: `chat-chain-selftest.mjs` (relation, node order), `relay/gate-selftest.mjs`
  (AI_OFF / AI_SW cases).
- **The key:** `.env.example` no longer has `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_MODEL` (never read); the key lives
  only on DBBLLM-CONFIG `dbb_llm_api_key`, entered by a tenant administrator on Configuration › General.
- `widgets/deploy/relay/licence-quota-gate.tbel`: the gate script exported by `relay/export-scripts.mjs` (reference copy
  next to the other relay scripts; it was missing from the repo since D-066).
- Round 8 integration (18 Oct): deployed on LOCAL from the final code (`deploy-node --go`); with LOCAL's master OFF a
  chat request answers "AI (LLM) use is switched off for the Dashboard builder chat ..." (checked as the app admin).
  vitest 376 pass, tsc clean, e2e 80 pass.

### D-071 Machine page / dashboard bar and Dashboard list on narrow screens, 18 Oct 2026 (Round 8 Y7, Akshay; App UI U-096)
Akshay: on smaller screens the options wrap to a second line (fine) but the alignment is off.
- **Renderer bar** (`widgets/src/entries/renderer.ts`): when the bar is too narrow for one line, class `dbb-wrap`
  (measured after every size or content change: ResizeObserver on the bar and its right-hand group, MutationObserver
  for new children, one requestAnimationFrame) puts the time window and the buttons on a second line from the title's
  left edge, the "?" at its right end, even padding above and below. The "?" button now sits inside the right-hand
  group (its last item) so it wraps with it. Observers are disconnected on destroy.
- **Dashboard list** (`widgets/src/entries/launcher.ts`): on a narrow page the tags go to a line of their own instead
  of squeezing the name; under 560 px the row's actions (Open / Open in builder) go under the details.
- e2e: the "?" test checks it is the last item of the right-hand group; a new case checks the two-line bar (left
  edges, "?" at the right end).

### D-072 Shared kit and role catalogue copies follow App UI round 9, 18 Oct 2026 (Round 9, Akshay; App UI U-098, U-099, U-101)
- `widgets/src/render/kit-css.ts`: the kit now has the highlight card style `.imx-hl` (`is-red` / `is-amber` / `is-green` / `is-blue` / `is-grey`,
  a soft gradient like the Alarm history "Active now" card), exported from the App UI kit (`export-kit`).
- `widgets/src/core/perm.ts`: the Playbooks page row moved to the side menu section "ACT" (menu restructure U-099);
  no permission changed. `test/perm-vectors.json` and `test/format-vectors.json` are byte-identical copies of App UI's
  (India region: week starts on Monday, U-098).

### D-073 A module the licence drops is gone from the Builder too, 18 Oct 2026 (Round 10 stream L2, Akshay; App UI U-102)
Akshay: "the module addition or specially the removal - removes it from all the pages where it is used ... Verify
once." App UI U-102 found the Alarm list offered without `alerts`. Same principle here: module off = gone, stored data
kept, back with the module. One place: `core/licence.ts` `WIDGET_LIC` (`alarms: 'alerts'`), `widgetLicensed(type)`,
`alertsLicensed()`.
- **Alarm list without `alerts`**: not in the palette or a widget's Type list (a saved alarm card keeps its own type
  there), refused by `addWidget` (a stale palette / drop); the "Alarm & health board" template is not offered
  (`Template.needs`) and the other templates leave their alarm list out; the default machine dashboard has none;
  the chat drops an `addWidget` / type change to `alarms` with a short warning, the system prompt says the app has no
  alarm list, and "Alarm list for everything I can see" is not suggested.
- **Existing dashboards with an alarm card**: the renderer (machine page and dashboard overview) does not place the
  card, no alarm is read, no error; in the Builder the card stays (empty) so a save does not lose it. The renderer and
  the Builder re-render when `alerts` changes (`onLicenceChange` probes).
- **Machine page edit menu**: "Alarm thresholds…" only with `alerts` (it edits the limits that raise alarms).
- **Listing / map stand-in**: no alarm counts (no alarm query), no Alarms stat or "N active alarms" chip without `alerts`.
- **Chat assistant** (`chatLicensed`): `builder` AND `builder.ai` AND `genAi` (the relay chain already refused a turn
  without genAi, D-066; now the Chat tab and "Describe it in chat" are not offered at all).
- Checked, nothing to gate: no Reports links, SPC or Energy & Carbon widgets in the Builder (the "Energy &
  performance" template reads raw power telemetry, not the Energy module); the Analyzer and Create playbook bar
  buttons were already gated (D-059 / D-068).
- Tests: `test/licence.test.ts` (genAi for the chat, widgetLicensed), `test/core.test.ts` "module gates (D-073)"
  (chat apply / prompt / suggestions, default dashboard, templates); tsc clean, vitest 385 pass. Built and deployed to
  LOCAL (`deploy-node.mjs --go`, lib 2026-10-18T16:00:45Z). Not run: e2e. The coordinator's uncommitted phone
  `.dbb-tw` line in `entries/renderer.ts` is kept.

### D-074 Round 11 audit fixes: the chat relay checks the role and owns its prompt; Apply failures and conflicts; size budget; templates on the one status rule; kit drop-downs, 19 Oct 2026 (Round 11 stream F5)
From the 19 Oct audits (AUDIT_SECURITY H5, M5; AUDIT_SERVICES B-Builder 1-5, S2; AUDIT_UI H2, M8, M10). Bugs and
security only, no new feature.
- **H5: the chat relay was an open LLM proxy.** Chain "DBB Chat relay (POC)" (`widgets/deploy/deploy-browser.js`):
  - **Role, server-side:** "Is chat request" -> The store (name, customer) -> Made by a user? -> To the user (by e-mail)
    -> The user (id, authority, customer) -> To the role registry ("iMEX Role Registry", the role guard's tenant-only
    store) -> Role (registry) `u_<id>`, `cfg_imexRoles` -> "Role and chat limit" (TBEL; `roleOf` / `page` copied from
    App UI `role-guard.mjs` ROLE_TBEL): tenant admin, or a customer user of the store's customer whose role has
    `dashboards.build` (implied at Full on Dashboards, tickable at View); anything unreadable = refused ("Your role could
    not be checked"); refusal "Your role can't use the chat assistant (it needs Build dashboards)". The role's
    `dashboards.applyMany` fills the prompt. The role error wins over every later reason (gate).
  - **Per-user limit:** 60 requests per user per hour (the browser's 30 turns make 1-2 requests each), `dbb_rate_<userId>`
    = {h, n} on the tenant-only "iMEX Keeper"; no keeper = not limited (the role check stays). "Chat limit reached (60
    requests per hour)".
  - **Prompt and tool are the chain's:** `widgets/src/core/chat-prompt.ts` (moved from chat.ts: `promptTemplate` with
    four markers, `fillPrompt`, `TOOL`, `PROVIDER_TOOLS`, `chatContract`); `npm run build:widgets` writes the contract
    to `widgets/dist/glue.json` (`chat`) and `dist/chat-contract.json`; DBB_DEPLOY / deploy-node put it into "Build LLM
    request". The browser sends `{v: 2, catalog, machine, messages}` only (`buildRequest`); the chain accepts only that
    (else "older version, reload"), plain-text user / assistant turns (the last one the user's), machine `D<n>` or null,
    catalogue at most 60,000 and everything at most 90,000 characters; it fills the role's apply rule, the licence's alarm
    list (`alerts`, from the gate), the machine and the catalogue. A client can no longer choose instructions or a tool.
  - **M5 forged reply:** the reply is written on the requesting USER (`dbb_chat_resp`, node "To the user (reply)"), which
    other customer users cannot write (checked on LOCAL: a Viewer's write to another user's attributes = 403); the old
    store slot `dbb_chat_resp_<userId>` is no longer read or written.
  - **No fan-out on the request path:** a node with two links of one type re-queues copies; on LOCAL that held the
    request about 110 s. The count record carries the request in metadata and "Restore the request" puts it back; the
    meter now runs after the reply is saved ("A provider call?", `llmCall`) instead of as a second link from "Parse LLM
    reply" (that D-066 fan-out probably delayed real replies too). Reply time on LOCAL now about 330 ms.
  - Other store attribute changes go on to the "iMEX Role guard" chain when it exists (the store profile's chain gets
    them instead of the root chain). The guard does not protect `dbb_*` yet (App UI owns the rule list).
  - Server mode (`deploy-node.mjs --target=server`): passes the guard chain, STOPs without the registry asset (install
    the role guard first), adds the UsesAppConfig relation before the chain (services audit S2).
- **M5 sinks:** `render/widgets.ts` image `object-fit` and link `buttonColor` / `buttonStyle` escaped.
- **Apply** (`core/store.ts` `apply`, `planWrites`, `seenSlots`; the builder's Apply dialog):
  - customer-wide Apply no longer writes inside the best-effort revision bump (a failure said "Applied");
  - every slot is read fresh first; a failure part-way puts back what was written (and deletes copy-mode copies), bumps
    `dbb_assign_rev` and says "It stopped after N of M changes, which were undone." (or what could not be put back);
  - the preview records what each slot holds (`ApplyPreview.seen`); Apply refuses with `ApplyConflictError` ("Someone
    else changed the dashboard of ... after you opened this. Nothing was applied.") when another administrator changed it
    meanwhile; per-type maps are merged into the fresh value.
- **Size:** uploaded (data:) images of one dashboard together at most 1,000,000 characters (`MAX_IMAGE_CHARS`,
  `checkDashboard`, and on upload in the builder); a save refuses a document over 2.5 M characters (`DOC_CHARS`) and
  keeps only as many earlier versions as fit in 8 M characters (`SAVE_CHARS`), so a big dashboard stays saveable.
- **Templates on the one status rule (D-064):** the status key is the machine type's status tag (else an automatic run
  key, else the old guess); status cards, run-state timelines and the running-time donut carry no colour rules of their
  own; timelines and "state" donuts without own rules use the machine model's words and colours (`modelStateMap`).
- **UI (AUDIT_UI H2, M8, M10):** every `<select>` in the Builder overlay is the app's kit drop-down (`render/kit.ts`
  `kitSelects` -> `window.imxKit.selects`; the native select stays when the kit is absent); the navbar edit menu's
  chosen row is bold + check (no fill, no left bar); the New dashboard option card has no fill; the listing's tree row
  is outlined, its colours are theme tokens (dark mode), its cards lost the coloured left edge.
- **Tests:** `widgets/test/round11.test.ts` (12), `kit-selects.test.ts` (3), `deploy/chat-chain-selftest.mjs` (+1 test,
  no-fan-out check, registry STOP), `deploy/relay/script-selftest.mjs` (new: 39 cases on LOCAL's TBEL engine: role,
  limit, request, reply, gate). tsc clean; vitest 27 files pass; e2e all passed; gate-selftest 19 pass.
- **LOCAL:** built and deployed (`deploy-node.mjs --go`, then `--chain-only --go`). Live: Viewer -> "needs Build
  dashboards"; app admin -> "AI (LLM) use is switched off ..." (master OFF), about 330 ms, reply on the user, nothing in
  the store slot; the Builder's Chat tab shows it (`scratch/f5-chat-live.mjs`). Test counters removed from the keeper.
- **Server:** widget push + `deploy-node.mjs --target=server --go-ahead=... --go` in the SAME session (the new widgets'
  v2 request is refused by the old chain and vice versa), and only after the role guard is installed there (the chain
  STOPs without the registry).

### D-075 Fonts from the platform when the app loader is present (App UI U-116, 19 Oct 2026)
- loadFont asks window.imxLibs (App UI loader) for the font file in the tenant's resource library; Google Fonts only without the loader or a copy. The Builder's own library has no other external address. Works without internet. Next: D-076.

### D-076 The Builder's colour, range and date controls are the app's (App UI U-114, 23 Oct 2026)
- The Builder already called the kit's selects() on its root (D-074). With the kit of U-114 that call also takes over `<input type=color>` (the browser's colour window is replaced by
  the app's colour list under the swatch), date inputs and lists, and the kit CSS gives the range sliders and check boxes the app's look: no Builder code changed. The generated kit CSS
  (widgets/src/render/kit-css.ts) is refreshed by the App UI's scripts/export-kit.mjs. The native-control guard found no other control in any Builder state (dashboard list, editor, rule editors, themes, New dashboard).

### D-077 Calculated and OEE values in the value lists (round 18 S4, 5 Nov 2026; App UI U-128, U-127, U-137; Reports D-127)
- `core/machine.ts` keeps `calc` (U-128) and `overlay()` passes it as `KeyMeta.calc` (`core/types.ts`). The property picker
  (`builder/controls.ts`) shows the app's "calculated" icon after the name with the formula as its tooltip ("Calculated: Motor
  power = Motor Power x 1.341"); typing "calculated" finds those values; style in `builder/styles.ts` on `--accent` (light and
  dark). Text lists (colour-rule property select in `editors.ts`, rich-text placeholders in `builder.ts`) say "(calculated)".
- OEE values (U-127) nobody named get names, units, decimals and their kind (`number` / `counter` / `count`) from
  `core/oee-values.ts` (22 chain keys; the same table as Reports `catalogue.OEE_VALUES` and App UI `_shared/machine.js`).
  `NOT_A_VALUE` = `Shift_Record`, `Current_Shift`, `imexStopReason`: not properties (`scope.mergeKeys` / `NOT_A_PROPERTY`).
  `scope.noDoubleUnit` drops a unit the name already ends in ("Motor power (hp)" + hp -> "Motor power").
- `widgets/test/machine-vectors.json` byte-identical with App UI; `calc-oee-values.test.ts` runs the new vector sections.
- Verified: vitest 448 (29 files), typecheck clean, e2e 80/80 (S4 run), browser check light / dark; built and deployed to LOCAL
  (round-18 close-out, `deploy-node.mjs --go`, app dashboard skipped).

### D-078 The chat follows the app's AI privacy setting (round 18 S5, 5 Nov 2026; AI Insights A-070, App UI U-138)
- `core/privacy.ts`: the TypeScript port of the shared rule (`widgets/test/privacy-vectors.json` byte-identical with App UI),
  plus `readSwitches()` (the side menu's copy of `imexLlm`, else one attribute read; unreadable = names hidden).
- `core/chat.ts`: `privacyEntities()`; `buildRequest(…, names)` replaces names before anything becomes text: the labels and
  names of machines and locations in the catalogue, the draft's titles, the conversation, the request and the correction.
  `chatTurn(…, opts.privacy)` reads the switches itself unless given. The answer (reply, questions, options, widget titles,
  dashboard names, tool input) is restored before it is checked and applied. Device ids and value keys are unchanged; the chat
  sends no readings, so "Send measured values" has nothing to remove. No rule-chain change.
- Verified: `privacy.test.ts` 38 (captured fake-transport bodies with no real names), vitest 448, typecheck clean.
- Server: `npm run build:widgets`, then push the three widget types (`scripts/mirror/push-widgets-target.mjs`). Next: D-079.

### D-079 The deploy keeps the Playbook AI hook and takes the settings forms from the build (6 Nov 2026)
- Found in the release check: LOCAL's three widget types had older settings-form wording than the repo, because
  `deploy-browser.js` kept its own copy of `widget-types.mjs` and it was not updated after D-050 (the renderer's
  `analyzerState` field was missing too). `build.mjs` now writes the forms into `glue.json` (`settingsSchemas`) and the deploy
  uses them; its own copy is only a fallback for an older `glue.json`.
- Also found: a deploy rewrote "DBB Chat relay (POC)" and dropped the Playbook AI hook (App UI `scripts/pb-ai-chain.mjs`,
  U-126), so Playbooks › "Ask AI" stopped reaching its chain on LOCAL. The deploy now carries the hook's two nodes over
  ("Playbook AI request?" + the "iMEX Playbook AI" input) on the False branch of "Is chat request", wired as the hook script does.
- Verified on LOCAL: hook re-installed, `deploy-node.mjs --go`, `pb-ai-chain.mjs --check` all ok after the deploy; the three
  widget types equal `widgets/dist/widget-types`; vitest 448. Next: D-080.

### D-080 Code review: request storms at 200 machines, long key lists, the live hub after a page is left, 10 Nov 2026 (product owner: efficiency, gaps, architecture; feature freeze)
A read-through of `widgets/src` and the chat relay for bugs, silent failures, unbounded reads, leaks, storage, concurrent edits, authorisation, chat cost and 200 machines. Fixes are small and change no feature.

**Fixed**
- **Long key lists.** `api.getAttrs` and `deleteAttrs` put every key in one URL. The store's list of dashboards (`dbb_d_*` + `dbb_vis_*`) passes the usual 8 KB limit at about 170 dashboards, which per-machine copies reach at 200 machines; the Dashboard list and the Open dialog then failed. Keys now go in parts of at most `MAX_KEYS_CHARS` (`keyChunks`). The same for undoing a copy-mode Apply.
- **One reload of the assignments.** `usage()` and `previewApply()` resolve every machine at once; a stale snapshot started one reload per machine (two entity queries each). `refreshOnce` shares it.
- **`previewApply` / Apply.** The per-machine key lists and slot reads run at most 8 at a time (`mapLimit`); no key lists when no widget needs them. A key list that cannot be read no longer reports every key as missing on that machine.
- **Live hub after a page is left.** Unused subscriptions were only dropped when a new one was added, so the old page's machines kept pushing (the navbar widget stays and carries the hub). Pushes now look once a minute (`dropIdle`), the reconnect does too, and the socket closes when nothing is left. A hidden tab keeps its subscriptions.
- **Live history by age.** Points older than 20 minutes (relative to the newest point) are dropped: a cached read is only extended for 5 minutes, and a 200-machine listing could hold hundreds of MB after a working day. `HISTORY_CAP` stays for fast keys.
- **Listing.** Machines without a catalogue listed their keys on every redraw (2 s): now kept 5 minutes (a failed read 30 s). A slow draw for the previous selection no longer replaces the new one.
- **Alarm counts.** `activeAlarmCounts` counted only the newest 1000 active alarms without saying so; it now reads up to 5 pages.
- **Line / area charts.** No read or subscription for machines whose lines are past the 8-line cap.
- **Audit.** An entry over 8000 characters was cut in the middle and was no longer JSON (an Apply to 200 machines). It now stays JSON (`auditEntry`, `truncated: true`, the detail as a cut text).
- **Builder Save.** A second Save while the first still checked the machines reported the user's own save as "someone else saved". One save at a time.

**Found, not changed (with why)**
- **High, accepted (D-012):** authorisation of `dbb_*` is in the browser only; any customer user can rewrite dashboards and assignments over REST. The role guard does not list `dbb_*` yet (App UI owns the list). Close it before production.
- **Medium:** `listDashboards` reads every full document (up to 2.5 M characters each). A small index attribute would fix it; that is a storage format change.
- **Medium:** re-running a copy-mode Apply leaves the previous per-machine copies behind, and no total budget limits a store. Deleting them is a product decision: they stay listed and can be reopened.
- **Medium:** two saves in the same moment can still both succeed (read, check, write; CE has no compare-and-set). A rule-chain writer would be a new component.
- **Low:** the chat relay's hourly counter is read then written, so a parallel burst can pass it; without the keeper there is no hourly limit; a licence without `llmCallsPerMonth` has no monthly cap. The role check and the provider's spending limit stay.
- **Low:** the catalogue limit of 60,000 characters refuses the chat with "too large" somewhere above about 500 machines (estimate from the row size, not measured).
- **Public repo:** no key, token, password value or customer data in tracked files or `backups/` (the one key-shaped value is the self-test's dummy). The server's address and login names (`admin`-style accounts, e-mail addresses) are in tracked docs and scripts.

**Tests:** `widgets/test/review-d080.test.ts` (12). `npx vitest run`: 460 pass (448 before). `tsc --noEmit` clean. Not run: E2E and the live checks (no ThingsBoard from here).

**Before a deploy:** `npm run build:widgets` (the tracked `widgets/dist` is from before these changes); no relay change.

### D-081 Data summaries: the shared rule and the service client (12 Nov 2026; App UI U-155; coordinator renumbers)
The TypeScript copy of the App UI's `window.imxCube` (docs/design/DATA_CUBES.md §3.3 and §4 in the App UI repo), so the
Builder picks the same level, cuts a period into the same parts and merges buckets the same way as the Analyzer and
Reports.

- **`widgets/src/core/cube.ts`.** `cubeLevel(from, to)`, `cubeParts(from, to, level, coverage)`, `cubeInterval(level)`,
  `cubeCombine(pieces)`, `cubeMerge(lists)`, `cubeUrl(...)`, and the client
  `cubeSeries(base, token, device, keys, from, to, level, fields?, opts?)` and
  `cubeSeriesMany(base, token, devices, keys, from, to, level, fields?, opts?)` (opts `{ timeoutMs, fetch, now }`). Both
  resolve null on any failure or after 1.5 s, so `series()` reads exactly as today. `base` undefined = `/cubes-api`
  (same origin); `''` / null = no service, no call. After a timeout, network error, 404, 5xx or an answer that is not a
  summary, calls to that address answer null at once for 60 s; 400 / 401 / 403 do not pause. Types `CubeLevel`,
  `CubePart`, `CubeBucket`, `CubeSeries`, `CubeMany`.
- **Not wired in.** `core/api.ts` `series()` is unchanged; the Builder stream calls these functions and adds the widget
  setting `cubesServiceUrl`.
- **Vectors.** `widgets/test/cube-vectors.json`, a byte-for-byte copy of the App UI's `tests/cube-vectors.json`.

Tests: `widgets/test/cube.test.ts` 13 pass. `npx vitest run`: 473 pass (31 files). `tsc --noEmit` clean.

### D-082 Data summaries: the dashboard speed baseline before the change (12 Nov 2026; App UI U-156; coordinator renumbers)
The UI repo's DATA_CUBES.md §9 asks for a Builder dashboard with 6 charts measured over 7 days (and 30) before `series()`
reads summaries, and again afterwards with the same script.

- **`scripts/measure-dashboard.mjs`** (Playwright, LOCAL only, as the app admin; `.env` `LOCAL_USER_PASSWORD` or
  `APP_USER_PASSWORD`, nothing printed). A fixture dashboard "Speed check (test)" is written to the customer's
  DashboardStore in the store format (`dbb_d_lrbase<hex>`, `dbb_vis_` private) with the attribute call Save makes, and
  removed at the end (an earlier run's leftover at the start). 6 charts on Blower 2, 3, 4: 3 line (one on 3 machines),
  1 area, 1 bar per interval, 1 heatmap. Each measurement opens the Machines page (fresh page: empty read caches), then
  moves into the dashboard (state `dashboard_overview`, `dbbDashboardId`): drawn = all 6 cards show a chart or "No data",
  settled = no request for 700 ms.
- **The period** is the page's stored time window (`dbb-tw:<user>:d:<id>`, a custom period). 30 days is not offered by
  the picker today (MAX_CUSTOM_MS 7 days); `loadView` does not cap a stored one, so the 30-day line shows what today's
  reads do over 30 days. "to now" and "fixed" (ending 2026-11-08 00:00 India time, the dense data of LOCAL).
- **Baseline (median of 3):** 7 days 0.7-0.8 s (10 history reads), 30 days 1.7-1.8 s (settled 3.0 s to now). The line
  widget reads its machines one after another (3 machines = 3 reads in a row). Results in the UI repo's
  `backups/pre-datacubes-20261110/longrange-baseline.json` / `.txt` (part `builder`); `--baseline` writes there, a later
  run (`out=<file>`) prints the baseline beside each line.

### D-083 Data summaries: charts over long periods read from the summary service (12 Nov 2026; App UI U-155; coordinator renumbers)
`core/api.ts` `series()`, the one place the Builder's charts read history (line, area, the value tile's sparkline), now
asks the data summaries service (internal name: data cubes; the UI repo's docs/design/DATA_CUBES.md §3.3 and §4) for
the part of the window it has built, with `core/cube.ts` (D-081). Everything else stays as it was.

- **When.** Only when the window is over 4 h (`cubeLevel`: 5-minute summaries up to 2 days, hourly up to 92 days,
  daily beyond) and the read is aggregated (AVG / MIN / MAX / SUM / COUNT; a raw read that `series()` already turns
  into AVG over a long window counts as AVG). 4 h or less, and raw values, read exactly as before, without a call.
- **Today's buckets kept.** The window keeps the buckets `series()` reads today: `step` = the larger of the level's
  bucket and `pickInterval(span, maxPoints)`, counted from the window's start, so a chart never gets more points than it
  asked for (7 days at 500 points: hourly instead of 30 minutes; 30 days: 3 h as before). The built part is narrowed to
  whole window buckets; the rest is read from the platform as before, in the same buckets: the head (only while the
  history is not built back far enough, or for a window longer than the build depth) and the open tail (from the window
  bucket that holds the end of the summaries to the end: minutes to one bucket). No window bucket mixes platform and
  summary data, so the platform's points are exactly today's and a summary bucket is the count-weighted merge
  (`cubeCombine`) of the level's buckets that start in it, stamped with its middle as the platform stamps its buckets.
  This replaces the contract's "platform part in the level's buckets" (§4): reading the head in today's buckets is
  fewer per-bucket statements, and an earlier version that read the level's buckets plus COUNT for mixed buckets
  needed up to 5 requests per chart and queued on the browser's 6 connections.
- **Fallback = before.** No address (setting blank), the service down, slow (1.5 s), refusing (401 / 403 / 400, e.g.
  the 2,000-bucket limit), an answer that is not a summary, nothing of the window built (coverage null, outside the
  window, or less than one whole window bucket), or a failing platform read of the rest: the old read of the whole
  window. After trouble `cube.ts` does not ask that address again for 60 s.
- **Keys not summarised** (`skipped`: text, JSON) are read the old way next to the summaries.
- **Cache and live append (D-021) unchanged**: the result goes into the same cache under the same key; a window ending
  now is extended with pushed points as before.
- **Setting `cubesServiceUrl`** on the machine dashboard and the navbar / edit menu widgets (default `/cubes-api`, the
  same-origin path nginx maps; blank = not used). Read in `bindWidgetContext` only when the widget's settings name it,
  so a widget without the setting leaves the address alone (each widget type runs its own copy of the library).
  Existing widget instances have no value and use the default. `setCubesBase()` for tests. `clearCaches()` also forgets
  the 60 s pause. `Agg` gains `COUNT`.
- **Speed check** `scripts/measure-dashboard.mjs` (D-082): `cubes=<url>` gives the page's Builder widgets the setting
  (the dashboard as the page receives it; nothing saved), `cubesvia=proxy` serves `/cubes-api/` through the test
  browser instead (adds the tool's own delay); summary calls are counted.
- **e2e:** the D-061 time window test waited a fixed 600 ms for the "Not live · ended" line, which is redrawn once a
  second; it now waits for the text (it failed about 1 run in 6 before this change too).

Speed on LOCAL (12 Nov, the service's history build still running and built back only to 6 Nov 09:00, so a 30-day
window still reads about 24 of its days from the platform; 3 interleaved rounds of 3 runs each, medians; with = the
page's widgets given `cubesServiceUrl=http://localhost:8092`, without = no service; baseline D-082):

| window | with summaries | without | baseline |
|---|---|---|---|
| 7 days to now | 0.5 / 0.8 / 0.6 s | 0.8 / 0.6 / 0.6 s | 0.7 s |
| 7 days fixed (to 8 Nov) | 1.2 / 0.6 / 0.6 s | 0.8 / 0.8 / 0.8 s | 0.8 s |
| 30 days to now | 3.5 / 2.3 / 1.5 s | 1.9 / 1.7 / 1.6 s | 1.8 s |
| 30 days fixed | 2.3 / 2.8 / 1.5 s | 1.6 / 1.6 / 1.6 s | 1.7 s |

7 days: as fast or faster, with a fifth of the chart bytes. 30 days: not shown to be "not slower" yet. While most of the
window is not built, the summary call comes before the platform read of the head (one extra round trip, slow at page
load when everything is busy), and the history build loads the same platform during the runs (high spread). This has to be
measured again once the build reaches 90 days (no head for 30 days). If it is still slower then, the next step is to
remember each machine's built range (per page, or per viewer in the browser) and start the head read together with
the summary call.

Tests: `widgets/test/series-cubes.test.ts` 23 (routing, the five aggregations equal to the platform's own aggregation of
the whole window with a built head and tail, unaligned window, skipped keys, nine fallback cases, the 60 s pause, the
setting, cache + live append). `npx vitest run` 496 pass (32 files); `tsc --noEmit` clean; `npm run test:e2e` passes;
`npm run build:widgets`; deployed to LOCAL; Playbook AI hook check ok.

### D-084 Data summaries: a stopped or missing service costs nothing; unknown values read as before (12 Nov 2026; App UI U-159; coordinator renumbers)
Round-1 verify: with the summary service down every fresh page load paid +1.3 s, because each widget type bundles its own
copy of `core/cube.ts` (its own 60 s pause) and the pause was lost on reload. A value the service does not know came back
as a measurement with no rows and was drawn as "no data".

- **`core/cube.ts`** (the TypeScript copy of the App UI's `cube.js`, same rules, same vectors): the state per service
  address lives on the page (`globalThis.__imxCubeState`, shared by every widget's copy and by the App UI's copy) and in
  localStorage (`imxCube.state:<address>`, every later page and tab; try/catch). `cubeState()` (`off` / `paused` /
  `good` / `unknown`) and `cubeRace()`; see U-159 for the rules.
- **`series()`**: when the window asks the service at all (over 4 h, an aggregation, an address), `cubeRace` decides:
  known good -> D-083's flow (summaries first, the old read only without them); paused -> the old read alone; not known
  -> `fromCubes` and the old read at once, the first good answer drawn (the summaries when ready before the old read).
- **Unknown values**: a value without a single summary row in the built part is read the old way beside the summaries,
  like a `skipped` one (as Reports does); no value with rows -> the old read of the whole window.
- **`clearCaches()` no longer forgets the service's state** (the builder calls it on open; the pause belongs to the whole
  browser). Tests reset it with `cube.cubeReset()`.
- **Tests**: `cube.test.ts` runs the new vector sections `state` (separate module instances per "copy", the page's map
  swapped per "page") and `race`; `series-cubes.test.ts` starts every D-083 case known good and adds 5 cases (silent service
  not known: drawn from the old read without waiting; one failure stops every copy and a reloaded page for 60 s, then the
  service is asked again; service answers first; a value without rows; no value with rows).
- **`scripts/measure-dashboard.mjs cubes=off`**: the setting blank (no call), to compare a stopped service with.

Measured: see U-159 (Builder lines there). Checks: `npx vitest run` 503 / 503, `npx tsc --noEmit` clean, `npm run test:e2e` all passed;
built and deployed to LOCAL.

### D-085 Data summaries: one call in flight per service address while its state is not known (12 Nov 2026; App UI U-160; coordinator renumbers)
Round-2 verify: with the service stopped, a fresh browser made one failed summary call per chart on the first dashboard
load (6 for 6 charts): each widget type bundles its own `core/cube.ts`, all of them started their call in the same moment,
before the first failure had paused the address.

- **`core/cube.ts`** (the same change as the App UI's `cube.js`, U-160): while an address's state is `unknown`, the first
  `cubeSeries` / `cubeSeriesMany` call to it is the page's call in flight (`globalThis.__imxCubeFlight[<address>]`, shared
  by every bundle's copy and by the App UI's copy); a call made meanwhile waits for it: trouble -> null at once (the 60 s
  pause the first call set), a summary -> it is sent, a 400 / 401 / 403 (state unchanged) -> it is sent in turn. Known
  good: calls go out together as before; paused / off: no call as before. `cubeReset()` also forgets the calls in flight.
  The readers are unchanged: `cubeRace` still reads the platform at once, so a waiting chart never waits for the service.
- **No change to `api.ts`** and none to the vectors (the concurrency is browser-only and covered by tests in both copies).
- **Tests** (`cube.test.ts`, 3 new): 6 calls on a fresh page with a failing service -> 1 request, all null within the
  failure's time, state paused (also the POST); a good first answer lets the waiting calls go, known good -> 4 at once, a
  401 keeps the state unknown and the next calls are still sent; two module copies (two bundles) share the call in flight.

Measured on LOCAL (12 Nov, one session, `scripts/measure-dashboard.mjs runs=3`, drawn, medians; stopped = an unbound port
that the browser refuses as slowly as the stopped container, U-159): 7 d now off 0.7 / on 0.4 / stopped 0.6 / off again
0.7 s; 7 d fixed 0.8 / 0.4 / 0.8 / 0.8; 30 d now 1.9 / 1.3 / 1.9 / 1.8; 30 d fixed 1.8 / 1.4 / 1.8 / 1.7. Container really
stopped (`docker stop`, restarted after, healthy), a fresh browser, 7 d fixed: 0.8 s with **1** summary call (was 6).
Checks: `npx vitest run` 506 / 506, `npx tsc --noEmit` clean, `npm run test:e2e` all passed; built and deployed to LOCAL.

### D-086 A licensed number of dashboards: `limits.maxDashboards` (12 Nov 2026; Control Centre CC-034, App UI U-163; coordinator renumbers)

Akshay (12 Nov 2026): a licensed limit on the number of distinct self-service dashboards on one installation, built like
the calculated values (CC-021). The licence carries `limits.maxDashboards` (absent = no limit; 0 = none can be created).

- **What counts:** every dashboard saved on the customer's DashboardStore asset = its `dbb_d_*` attribute keys, shared and
  private alike, and every per-machine copy ("Customise for this machine", an apply as copies). Deleting a dashboard, or
  resetting a machine's copy, frees the slot. Linked applies and personal views create nothing and are never refused. The
  licence keeper on the server counts the same keys for the usage report the Control Centre shows (App UI U-163).
- **core/licence.ts:** `dashboardLimit(L)` reads `limits.maxDashboards` (`limits`, else `status.payload.limits`): a whole
  number 0 or more, floored; absent, blank, negative, boolean or text = null (no limit). `dashboardLimitMessage(limit,
  count, adding)`: "This installation has reached its N licensed dashboards (every saved dashboard counts, including
  private ones and per-machine copies). Delete one or ask for a larger licence."; limit 0: "...allows no new dashboards.
  The saved ones can still be viewed and edited; ask for a larger licence."; several copies: "has N of its M licensed
  dashboards; K per-machine copies would go over the limit ...".
- **core/store.ts:** `countDashboards(ctx)` (one keys read of the store), `dashboardRoom(ctx, adding)` (null when there is
  room or no limit — then nothing is read; limit 0 reads nothing either), `DashboardLimitError` (limit, count, adding).
  `saveDashboard` asks for room for every NEW id (an existing one never: editing, restoring, renaming go on at and over the
  limit); `apply` asks for all its copy-mode copies at once before anything is written; `customise` goes through
  saveDashboard. UI-side like every check here (D-012): customer users write the store directly, there is no relay op.
- **builder/builder.ts:** the New dialog and the Save-as name prompt say the message first (toast, nothing built); the
  assistant's `startNewDashboard` is answered "Not started: ..." in the chat without touching the draft (the hold / where
  flow is unchanged otherwise). A refused save shows the same message as "Save failed: ...".
- **Tests:** `widgets/test/dashboard-limit.test.ts` (7): parsing, messages, no limit reads nothing, limit 2 refuses the
  third and frees on delete, limit 0, customise, apply as copies refused before any write. The e2e suite has no licence
  fixture, so no e2e case. `npx vitest run`, `npx tsc --noEmit`, `npm run test:e2e`, `npm run build:widgets` run (see the
  CHANGELOG row). NOT deployed to LOCAL (another workflow was measuring there).

### D-087 Data summaries: the standard deviation's m2 in core/cube.ts (13 Nov 2026; App UI U-177, summaries service C-007, Reports D-137; coordinator renumbers)

Akshay (13 Nov) approved adding the standard deviation to the summaries before the server release. Pinned contract (App
UI `docs/design/DATA_CUBES.md` §2 / §3.3): per bucket `m2` = the sum of squared deviations of its numeric readings from
the bucket mean (n = 1 -> 0), merged by Chan; standard deviation = `n >= 2 ? sqrt(m2 / (n - 1)) : null` (sample).

`widgets/src/core/cube.ts` only (no widget changes; dashboards may offer it later):
- `FIELDS` has `'m2'`; `CubeBucket.m2?: number | null`.
- `cubeCombine` / `cubeMerge` combine `m2` by Chan in list order (`d = avg_b - avg_a`, a piece's avg else sum / n;
  `m2 = m2_a + m2_b + d*d*na*nb/n`); only when every piece has n, m2 and an average, else no m2 in the result.
- `cubeSd(row)`: the sample standard deviation, null for n < 2, no m2 or a negative m2.
- `cubeRaw(readings, ts)` / `cubeRawBuckets(readings, edges)` (types `RawReading`, `RawBucket`): a bucket
  `{ ts?, n, sum, avg, min, max, m2 }` from raw readings and the raw `{ ts, value }` readings cut at the reader's bucket
  edges, to join a raw head / tail of at most 4 h with `cubeMerge`. A larger uncovered part has no standard deviation.
- `widgets/test/cube-vectors.json` byte-identical to the App UI's (`node scripts/export-kit.mjs --vectors` there);
  `widgets/test/cube.test.ts` runs the new sections `sd`, `raw`, `rawBuckets` (numbers within 1e-12 relative) and a raw
  tail joined to a head bucket = the sample standard deviation of all 40 readings.
- `npx vitest run`: **511 passed (32 files)** at first; re-run in the evening **518 passed (33 files)** (another stream added a file); `npx tsc --noEmit`: clean. Not deployed, not committed.

### D-088 Messages a user can understand: one wording table, the chat relay sends codes (15 Nov 2026; Akshay's review: "an expired key showed DBLLM not configured"; App UI shared wording, AI Insights A-076, Reports D-138; coordinator renumbers)

Akshay (15 Nov, dark-theme test): Generate with AI on an expired key showed an internal name ("DBLLM not configured or
something"). "The end user need not know this ... check ALL such messages ... customer-appropriate responses."

- **One wording table** `widgets/src/core/usermsg.ts` (same sentences as the App UI's shared helper, AI Insights
  `AIML.userMsg` and Reports `widget/src/usermsg.ts`): no access, not licensed, not available right now (try again in a
  few minutes, then contact your administrator), **AI is not available right now. Contact your ITHENA administrator.**,
  someone else changed it (reload), not found, offline, session expired, out of date (reload), no data yet.
  `friendlyError(e, action)`: a `UserError` (messages written for the user: store validation, conflicts, the licence
  limit, role checks) is shown as it is; a refused platform call reads by status (403 no access, 404 gone, 409 changed,
  401 session, else "Could not <action> right now. Please try again in a few minutes. If it keeps happening, contact your
  administrator."); exception text is never shown. The detail goes to `console.warn('[dbb] <action>: ...')`.
- Used for every toast and banner that showed `e.message` (builder load / open / save / apply / restore / delete,
  launcher, listing, renderer, the ticket form, a widget's "Could not load data (<status> <text>)"). Store and access
  warnings no longer name the store asset, the widget setting `customerId` or "Selected node".
- **Chat relay** (`deploy-browser.js` "Error reply"): writes `code` (AI_UNAVAILABLE | AI_BUSY | AI_OFF | AI_SW |
  NOT_LICENSED | QUOTA | RATE | ROLE | ROLE_ERR | TOO_BIG | RELOAD), a sentence in `error` (no provider, config asset,
  key attribute, model attribute, platform name or status code) and `detail` = the start of the provider's answer (for the
  console; the REST node's own error text, which may carry the request, is not copied). A refused, expired or missing
  key, an unknown model or unreadable settings = AI_UNAVAILABLE; rate-limited, overloaded or not reachable = AI_BUSY
  (the builder still retries once, now by code). "Parse LLM reply" adds `code: NO_OPS`.
- **The builder** maps the code (`chatError`); replies of a relay not yet redeployed are mapped from their old English
  text (`chatCodeOf`), so the server's current chain already reads right with the new widgets.
- "I couldn't build that: <reason>" keeps the reason only when it is plain words (`plainReason`: no aliases, op or
  schema names); the model's problems go to the console.
- Tests: `widgets/test/usermsg.test.ts` (wording, statuses, old relay texts, the relay script's sentences); e2e "chat: an
  expired AI key reads 'AI is not available right now'"; `widgets/deploy/relay/script-selftest.mjs` +12 cases on
  LOCAL's script engine (nothing stored). Deploy: the integrator redeploys the chain (deploy-node.mjs) with the widgets.
- Wording check against the App UI stream (wt-msg-appui `widgets/_shared/msg.js` KINDS, 15 Nov): the secondary sentences (AI down = "AI is not available right now. Please try again in a few minutes. If it keeps happening, contact your ITHENA administrator.", offline, signed out, not found, busy, out of date) are copied from it. The six common sentences follow the coordinator's list and DIFFER from that branch (role / license / conflict / no data): the integrator picks one and aligns all four repos.

**Integration (15 Nov 2026).** The role, license and conflict sentences are now the App UI table's (U-184: "Your role does not allow this. If you need it, ask your administrator.", "This is not included in your license. Contact your administrator.", "Someone else changed this in the meantime. Reload the page and try again."); the App UI took this repo's no-data sentence. The round's notes were renumbered at the merge.

### D-089 Toasts: centred a fifth up and on screen long enough to read (15 Nov 2026; App UI U-185, Reports D-139; coordinator renumbers)
Akshay (15 Nov): the prompts sat at the bottom right and vanished too fast. Inside the iMEX app the Builder already uses
the app's one toast (D-045), which now sits centred about a fifth of the window up, stays at least 5 s (an error 8 s;
about 250 ms a word longer), pauses while pointed at and has a close button. The Builder's own toast (the stand-in app,
the test harness) follows: 22 % up, the same times, paused while pointed at, 14 px. `render/kit-css.ts` exported from
the App UI (kit 20261115.0818); `widgets/dist` rebuilt (`npm run build:widgets`); vitest 518/518.

**Integration (15 Nov 2026).** With the stack a fifth of the way up, a toast lay over the footer buttons of an open dialog (the e2e tests "Open dialog" and "Apply: replacing ..." could not click OK; pointing at the toast also paused it). The stack now moves below the dialog when there is room, otherwise to the top centre, when a toast is shown and when a dialog opens or closes (`placeToasts` in `builder/ui.ts`), as the app's kit does. e2e all passed after it.

### D-090 The Builder's own screens on the app's one type scale (15 Nov 2026; Akshay's review; App UI U-191 .. U-193 and `docs/design/TYPE_SCALE.md` there, AI Insights A-077, Reports D-140; coordinator renumbers)
Akshay: section header, sub-section header, label and value at the same size and weight across the application.

- `widgets/src/render/scale-css.ts` (`SCALE_CSS`), appended to the core CSS in `render/theme.ts` (injected on every
  Builder page); each selector starts with `html ` so it wins over the builder, list and menu sheets injected after it,
  and no line of those sheets changes. Sizes and weights only (the kit's `--imx-fs-*` / `--imx-fw-*` tokens, each
  with its value as fallback); colours stay with the sheets, light and dark.
- What changes: dialog titles 17/700 (were 16/600); the side panel's groups ("Widget", "Data source", "Theme",
  "Background") 14/700 (were 12.5/600); field labels 12.5/600 (were 11/500); what a field holds 14 (was 12); hints 13
  (were 12); the palette's eyebrows ("VALUES", "CHARTS") and the Edit menu's 11.5/700 (were 10.5-11/600); the Open
  dialog's table header 12/600; the start screen's title 20/700; a dashboard's name in the Dashboards list 14/600
  (was 14.5) with its line 13.
- Not changed on purpose: the dashboards the Builder makes (card titles, values, charts) follow the dashboard's own
  Theme; the side panel already puts short fields side by side (Unit and Decimals, Accent colour and Font).
- `widgets/src/render/kit-css.ts` regenerated from the App UI kit (ui-density; it carries the tokens). The integrator
  runs the App UI's `scripts/export-kit.mjs` again after merging.
- Checked: `tsc --noEmit` clean; `vitest run` 518 passed (33 files); `test:e2e` all passed; on LOCAL without saving
  anything (the page was given this build in the browser only): Dashboards list, the Builder with a widget selected,
  light and dark, 1440 and 360 px (no sideways scroll).

### D-091 The Builder's own toasts sit 10% up (15 Nov 2026; App UI U-194)
- `.dbb-toasts` `bottom: 22%` -> `10%`, as the app's kit (Akshay: "further down, maybe 10%"). Kit CSS copy re-exported (20261115.1131).

### D-092 Standard deviation as a widget aggregation (16 Nov 2026; Akshay's status item #71 "Reports and dashboards offering standard deviation"; App UI U-178 / U-177, Builder D-087; the Reports half in its own repo; coordinator renumbers)
The platform cannot compute a standard deviation; the data summaries keep `m2` per bucket since imex-cubes 0.2.0 (D-087).
The Builder now offers it wherever a widget lets the user pick avg / min / max / sum, except the donut.

- **Code `SD`** in `WidgetSettings.agg` (`core/schema.ts`: `['NONE','AVG','MIN','MAX','SUM','SD']`). Stored dashboards
  without it parse as before. A build older than this one would refuse a dashboard that holds `SD` (strict enum), so the
  widgets of a release go out together. The chat prompt and tool are unchanged (the assistant is not told about `SD`):
  `widgets/dist/chat-prompt.mjs` changed only by the schema enum, and `chat-contract.json` (the relay's prompt and
  tool) did not change, so the relay chain needs no redeploy.
- **Where** (`core/sd.ts` `aggChoices`, `SD_TYPES`):
  - Line / area: avg, min, max, **standard deviation**, Raw values.
  - Bar / heatmap: avg, min, max, sum, **standard deviation**.
  - Not on the donut "share by machine" (a share of spreads means nothing). A donut that keeps `SD` from another type
    shows the average.
  - The value / KPI / summary tiles have no aggregation choice and are unchanged.
- **Reads** (`core/sd.ts`): the SAMPLE standard deviation, `cube.cubeSd` = sqrt(m2 / (n - 1)) for n >= 2.
  - **A window of 4 h or less** (the usual 1 / 2 / 4 h ranges): read entirely from raw readings (one platform read,
    `agg=NONE`, limit 50 000) and bucketed with `cubeRawBuckets`. No service is needed, so this works while the
    summaries are down.
  - **Longer windows**: one summary call (`fields=n,avg,m2`, the level of `cubeLevel`). It covers the whole level
    buckets inside the coverage, on the coverage's own grid (India hours are UTC :30). An uncovered head or tail of
    4 h or less is joined from raw readings by Chan's merge (`cubeCombine`).
  - **No value ("not available")**: an uncovered part over 4 h, a summary bucket without m2, or a raw read that may be
    cut by its limit. The buckets such a part touches stay empty. A partial figure is never shown as the whole.
  - **The whole-window value** (bar "Compare machines", `sdWindow`): a number only when all of the window has one.
- **Never sent to the platform as an aggregation**: `api.ts` `PLATFORM_AGGS` makes `fromPlatform` / `readAgg` (`series()`,
  `windowAgg()`) throw before sending any other aggregation; the widgets branch to `core/sd.ts` before those.
- **Buckets**:
  - **Line / area**: `auto`. Each key gets the smallest step of `pickInterval`'s ladder that is at least
    `pickInterval(span, 120)` and holds about 8 of its readings. Readings 5–10 min apart in 1-min buckets would leave
    every bucket without a spread.
  - **Bars** (15 min / hour / day) and **heatmap cells**: their own steps, at least the level's bucket.
  - A point is stamped in its bucket's middle, as before.
- **Cache**: kept 55 s (a window ending now) or 5 min (a past window), cleared by `api.clearCaches()`
  (`onClearCaches`). Nothing is appended live; the next read is exact again.
- **Availability** (`sdWhy`, `sdAvailability`; as the Analyzer, U-178):
  - Disabled with **"Needs data summaries"** when:
    - the service is off (no address) or paused (trouble less than 60 s ago);
    - the licence's `dataCubes` is false (`licHas`: ON unless a licence says false);
    - the service answered 403 `{error:'licence'}` in the last 10 minutes (seen by the summary call's fetch).
  - Good or not known yet: offered.
  - The editor checks again as the list opens (pointerdown / focusin on the Aggregation field), so the stale 'unknown'
    of the first draw never decides (U-178 "Fixed (1)"). `sdFreshen` sets `disabled`, `data-sub` (the kit's muted
    second line) and `title`.
- **Drawn output**:
  - The card header gets a **"Std. deviation"** chip (`statChip`, the time window chip's look). On a narrow card it
    wraps under the title instead of pushing the title out.
  - Line legend: "<name> · Std. deviation", shown even for one line.
  - Bar tooltip: "<machine> · Std. deviation of <value>".
  - Heatmap tooltip: "· Std. deviation". An empty cell of a part without one says "Not available".
  - The value's colour rules and limits do not apply to its spread: no threshold lines, bars in series colours, the
    heatmap ramp even with "Use the Colours rules".
- **Plain sentences** (no platform or service names):
  - **"Standard deviation needs data summaries, which are not available right now."**: the summaries are needed and
    cannot be used. It takes the place of the chart, never an error.
  - **"Standard deviation is not available for part of this period."**: the chart is drawn with a gap and the
    sentence underneath (laid out before the drawing, so it never overlaps the axis). The sentence alone when nothing
    is left to draw.
  - "Standard deviation is not available for this period.": the summaries answered but cover none of it.
- **Tests**: `widgets/test/sd.test.ts` (21). The fake summary service builds n / avg / m2 from the fake platform's
  readings; every figure is compared with the plain two-pass sample sd of the readings (within 1e-9). Covered:
  - Reads:
    - 4 h from raw, whole and per bucket.
    - 7 days of summaries plus a 1 h raw tail; 6 h buckets; an unaligned start; a 3 h raw head joined.
    - A 10 h head gives a gap and 'part'. A bucket without m2. No coverage gives 'none'.
    - The service down gives 'off', then no call while paused, and 1 h is still read raw. No address.
    - Licence false: no read at all. A 403 licence answer greys the option.
    - The cache.
  - Never to the platform: series / windowAgg refuse SD without a request, and every test checks that no request had
    `agg=SD`.
  - The editor and wording: `sdWhy` and the fresh state, the choices, `sdFreshen`, the words.
  - The schema: SD accepted, old dashboards parse, unknown codes refused.
  - The automatic bucket.
  - e2e "D-092: standard deviation ...": the line's choices, picking it, chip and legend, greyed with "Needs data
    summaries" after a pause and offered again on focus, the 8 h sentence, bar offers it, no `agg=SD` request.
- **Checks**: `npx tsc --noEmit` clean; `npx vitest run` **550 passed (35 files)**; `npm run build:widgets`;
  `npm run test:e2e` **82 passed**. Deployed to LOCAL (`deploy-node.mjs --go`, skipAppDashboard).
- **Live on LOCAL**: Playwright as the app admin, with a private fixture "Std deviation check (test)" on Blower 2 / 3 / 4
  Airflow Rate (removed afterwards). The page's `/cubes-api/` was served from :8092 by the test browser, or aborted.
  - 7 days ending 15 Nov 00:00 IST: bars per machine 1,195.0 / 542.0 / 189.4 CFM. The pooled sd from the summaries'
    hourly n / avg / m2, worked out separately: 1194.9621 / 541.9604 / 189.4005.
  - The line's 3 h bucket 8 Nov 03:00–06:00 IST: 22.0 CFM. The plain sd of its 238 raw readings: 22.0433.
  - 26 Oct – 2 Nov (the summaries start 27 Oct 20:00 IST): gaps and "not available for part of this period".
  - Summaries aborted: every card shows the plain sentence, and the Builder's list greys the choice with "Needs data
    summaries".
  - Light and dark at 1440 and 360 px. No `agg=SD` request.

### D-093 Version 5.0: the iMEX v5 version scheme (16 Nov 2026; Akshay; main note Control Centre CC-051)

Akshay (16 Nov 2026): every iMEX version is the iMEX release in two parts: **5.0** now, then 5.1, 5.2 ... (never x.y.z
again); git tag `v5.0` (made by the coordinator). Here: `package.json` 5.0. The Builder's build stamp (`LIB_VERSION` /
store attribute `dbb_lib_version` / "built <ISO time>" in the widget-type description) is a staleness check (the
"Reload the page" banner), not a product version, and is never shown as a version: unchanged.

### D-094 Final QA v5.0 fixes (17 Nov 2026; stream F4): plain words, touch targets, Stops on the machine bar, a way out of "not in your access", and a phone layout script for the app dashboard

Findings W-38, W-14, S-09, W-22, R-07 (Builder widgets) and S-01, S-02, D-08 (the app dashboard's layout; script only).

- **W-38**: the dashboard grid's delete tool is titled "Remove" (was "Remove (Delete)"; `render/grid.ts`).
- **W-14**: the dashboard-limit messages say "license" (US, as the app's "License" page name): "This installation's
  license allows no new dashboards ...", "... ask for a larger license." (`core/licence.ts`). Code names (`licence.ts`,
  `licHas`, the `licence` page key) are unchanged.
- **S-09**: on touch screens (`@media (pointer:coarse)`) the machine bar's buttons (`.dbb-rbtn`) are at least 40 x 40 px
  and the period chip (`.dbb-tw`) 40 px high (both were 28 px); with a mouse the bar keeps its compact size
  (`entries/renderer.ts`).
- **W-22**: the machine bar has a "Stops" button (the side menu's Losses icon) after Analyzer: it opens the app's
  `machine_stops` state with the parameters the Losses page uses for its own machine link (`entityId`, `entityName`,
  `entityLabel`, `selectedEquipment`; `stopsParams`). Shown only when the dashboard has that state, the role does not
  hide Losses (`perms.page('losses')`; the state belongs to the Losses page) and the licence has `losses`. Checked on
  LOCAL as a Viewer with one machine: bar "Analyzer · Stops · Create ticket (locked)"; Stops opened Compressor 1's
  Stops page.
- **R-07**: a machine outside the user's access (opened by URL): the bar shows only the title "Machine" (never the
  machine's name) and the page body shows the app's lock empty state, `imxShell.noAccess('machine')` ("This machine is
  not in your access · Choose another machine, or ask your administrator."; a copy when the shell is not on the page),
  with a "Go to Machines" button (state `listing`, where the dashboard has it). The coordinator suggested
  `noAccess('equipment')`; that kit text is "No equipment assigned to you yet", wrong for a user who has other
  machines, so 'machine' is used. Checked on LOCAL: the button opens the Machines page and the state is gone.
- **S-01 / S-02 / D-08: `scripts/mirror/mobile-layout.mjs`** (dry run by default; `--go` backs the dashboard up to
  `backups/<day>/` and saves once; the platform's version check refuses a save over a newer hand edit; the server only
  through `newTenantClient()`, which refuses the read-only SOURCE tenant; `--local [--dashboard <id>]` for LOCAL). For
  every state's main layout: `mobileAutoFillHeight` true, `mobileRowHeight` 8, side menu / launcher cells
  `mobileHeight` 1, the side menu cell's `mobileHide` removed; a page cell without `mobileHeight` gets the usual share
  (71 rows, 64 under the page header; the server's alarm history, the developers' widget, placed by hand: only its
  layout cell, not the widget); the listing's `imex_org_hierarchy`: `showTitle` false, title "Organization Hierarchy",
  and its cell `mobileHeight` 2. Why 2: below 960 px the tree is a sheet over the cards and its cell is drawn 0 px high
  (imex_org_hierarchy CSS), so with the filled layout its 71-row share left the cards half the screen; in a 1-row cell
  the platform never started the widget (no tree, no "Organisation" button); 2 rows work (tested).
  - Tested on a throwaway LOCAL copy of the app dashboard (menu cells set hidden like the server's; deleted afterwards):
    before at 390 px the `default` state never loaded the app shell; after: shell on every page, the grid exactly the
    screen height (844 / 1024 px) on default, listing, machine, reports, user_management, analytics; listing cards 799
    of 844 px with the tree sheet and its button working. Second run: "nothing to change".
  - Server dry run (GET only, 17 Nov 2026, NEW TENANT iserv-demov2.ithena.app, dashboard db4109a0-c279-11f1-9f70-2b66090a5d6c
    version 73): 36 states, 90 changes: 36 x `mobileAutoFillHeight false -> true`, 30 x `mobileRowHeight 12 -> 8`,
    6 x `mobileRowHeight 6 -> 8`, `mobileHide` removed from the side menu cell in `default` and `machine`, side menu and
    launcher `mobileHeight 2 -> 1` in analytics and the five aiml_* states, alert_history
    `imex_v5_alert_history_page` cell `mobileHeight undefined -> 64`, listing hierarchy `showTitle true -> false`, title
    "Orgnization Hierarchy" -> "Organization Hierarchy", cell `mobileHeight 71 -> 2`. NOT applied: `--go` on the
    server only on Akshay's go-ahead.
  - LOCAL's own app dashboard is generated by the App UI repo's `scripts/make-test-dashboard.mjs` (~398: sets
    `mobileAutoFillHeight: false`, `mobileRowHeight: 12 / u`, `mobileHeight = sizeY`): the same rules belong there or the
    next run undoes them; not changed here (App UI is another stream's).
- Checks: `tsc` clean; vitest **553 passed** (35 files; new: `stopsParams`, `machineNoAccessHtml` kit and copy);
  `npm run test:e2e` all passed; `npm run build:widgets`; deployed to LOCAL (`deploy-node.mjs --go`, skipAppDashboard).
- Help: the machine page's Stops button and the "not in your access" page (Machines Help article).

### D-095 Wording: no "device" on the dashboard cards; access summary lines say sites (18 Nov 2026; Akshay's go-ahead "Yes, fix them" for App UI U-210's list; App UI U-211)

- A card whose machine does not send its value says **"Not available for this machine (<machine> doesn't report <value>)"**
  (was "Not available on this device (...)"); the "—" cells of the multi-value and table cards have the tooltip **"This
  machine does not report this value"**; the Save warning names the new text (`render/widgets.ts`, `builder/builder.ts`).
- `core/access.ts` summary lines, the same text as the App UI's `widgets/_shared/access.js`: **"Not at a site"** (was "Not
  in a location") and **"+N sites outside your access (kept)"** (was locations); `widgets/test/access-vectors.json`
  byte-identical with the App UI's (also in Reports, AI Insights, Cubes).
- Checks: `tsc` clean; vitest 553 passed; `npm run test:e2e` all passed; `npm run build:widgets`; deployed to LOCAL
  (`deploy-node.mjs --go`, dbb_lib_version 2026-11-18T06:21:26.632Z); server: the three widget types with
  `push-widgets-target.mjs --only=imex_dbb_*` (dry run first, backup `backups/2026-11-18/`), then the App UI's
  `dbb-version-set.mjs` (store stamp 2026-11-16T20:07:41.778Z -> 2026-11-18T06:21:26.632Z, dry run first).
- Help: the Dashboards guide and question ("Not available for this machine"), App UI repo.

### D-096 The "Current shift" card and the crew on shift; "Current shift" / "On shift: <crew role>" in the value cards (19 Nov 2026; Akshay: "Lets include in this iteration ... showing Operator from Crew roster on the dashboard and providing that provision in the dropdown on property selection for widgets like value card"; App UI U-218; LOCAL only)

What a dashboard can show now, all worked out in the browser (nothing stored, no server load):

- **New widget type `shiftinfo` ("Current shift", Values group).** For the dashboard's machine (`current`), one chosen
  machine (`fixed`) or a chosen site (`nodeQuery` with the site asset and profile `''`; the builder offers only the assets
  that directly contain machines, `Builder.sites()`). It shows the shift running now with its start and end in the site's
  zone (a "(New York time)" note when the browser is elsewhere), a meter of the shift so far, the time left and the next
  shift; "Between shifts" (with the shift that ended last) and "No shifts set up" ("An administrator sets them in
  Settings › Shifts & holidays."). Option **Show who is on shift** (`settings.showCrew`): every crew role of the roster
  with the names of the people on shift now at the site ("Nobody planned" for a role without anyone). No property, no
  Colours tab; Style works (value size, colour, alignment). The page's time window does not move it (always the present).
  Checklist (render/widgets.ts header): schema (WIDGET_TYPES, LABELS, GROUPS, CAPS, DEFAULT_SIZE, `showCrew`), compat
  (ACCEPTS `[]`, always compatible), the draw branch `drawShift`, builder defaults (title "Current shift", "This machine",
  or the first site on a standalone dashboard) and the Settings fields, palette icon, the chat prompt (type, binding,
  machineType "ALL" for a site). Also: the phone minimum height, the design pass height (5 rows with the crew), the
  skeleton, the Style tab, the palette help text.
- **Computed properties in the property list** of the value card, the status indicator and the multi-value card (the cards
  that show text of one machine), FIRST in the list: **Current shift** (key `@shift`, "from the shifts") and one
  **On shift: <crew role>** per role of the roster (key `@crew:<roleId>`, "from the crew roster"), named after the roster's
  own roles. Worked out for the card's machine (its site for the crew), at the end of a time window that has ended,
  else now. A role removed from the roster keeps the card working ("This crew role is no longer in the roster"). The
  builder never picks one by itself (fixKeys / a new card start on a reading). The computed keys are never read as
  readings: not sent to the platform, not given to the Analyzer button, not checked in the apply preview; the chat's
  catalogue lists them (`computedKeys`) and its validation accepts them on those three types only.
- **The old "Shift" property is no longer offered** (`scope.NOT_OFFERED`: `shift`, the calendar month the developers' old
  shift chain writes, and NOT_A_PROPERTY also where the catalogue names it, e.g. the OEE chain's `Current_Shift`, which
  the computed "Current shift" replaces). A widget that already shows one keeps it: drawn as before and still in its own
  property list. Pickers, the chat catalogue and the new-card default use the filter; `ctx.profileKeys` is unchanged.
- **The crew core in TypeScript** (`core/crew.ts`): the reading half of the App UI's `widgets/_shared/crew.js` (parse with
  the version 1 migration, planOf, roleOf, team, people, crewOn, coverage, the shift meaning / reassign (M-6), onShift,
  sameShift, isManager, abbr), line-by-line; the editing half stays in the app. Contract: the new shared
  `widgets/test/crew-vectors.json` (6 cases, 78 queries, byte-identical with the App UI's `tests/crew-vectors.json`,
  source `tests/crew-vectors.src.mjs` there, expectations written by hand). Cross-check on LOCAL's real roster: both
  cores give the same people for 290 instants (Mumbai and Pune, ±72 h, 0 differences).
- **Browser side** (`core/shiftcrew.ts`): the roster (`imexCrew` on System Configuration, `api.systemConfigCrew`, at most
  every 2 min per page), the calendar (`core/shifts.ts`, 5 min), the names (5 min). The site of a machine = the asset that
  directly contains it (as the app's crew core); a site's crew uses the site's calendar and chain.
- **Names, and who sees them.** The names come the app's own way (Settings › Crew, Users & roles, Losses): a customer
  user `GET /api/users` (its own customer's people; checked on LOCAL 4.3.1.5: 200 for the Admin and the Viewer, 14
  users), a tenant administrator `GET /api/customer/{id}/users` (the launcher's customer, else the customer of System
  Configuration). No new privilege, no relay. **Akshay 19 Nov chose names visible to all dashboard viewers ("Option
  1")**: everyone who can open the dashboard sees who is on shift, whatever their role's Crew roster level (the built-in
  Viewer and the Operator template included); the Crew roster permission still guards only the app's Settings › Crew
  roster page. (The first build of this entry hid names from Crew = Hidden roles; removed.) A person missing from the
  list shows "Name not available"; when the list cannot be read at all the crew parts say "Names not available" (not a
  role sentence), and the next update asks again (a failed read is not kept).
- **The page bar** of a dashboard whose cards read no machine data (only Current shift / computed / text cards) no
  longer says "Waiting for data…" for ever: the "Updated" indicator is hidden (`renderer.ts readsData`).

Files: `widgets/src/core/crew.ts` (new), `core/shiftcrew.ts` (new), `core/api.ts` (systemConfigCrew, assetCustomer,
customerPeople), `core/schema.ts`, `core/compat.ts`, `core/scope.ts` (NOT_OFFERED), `core/chat.ts`, `core/chat-prompt.ts`,
`core/design.ts`, `core/store.ts`, `render/widgets.ts` (drawShift, drawComputed, keyMeta, multi-value), `render/theme.ts`
(`.dbb-shift`), `render/icons.ts`, `render/kit.ts`, `render/grid.ts`, `builder/builder.ts`, `builder/editors.ts`,
`entries/renderer.ts`; tests `widgets/test/crew.test.ts` (new), `crew-vectors.json` (new, copy), `shiftcrew.test.ts`
(new), `fake-tb.ts` (users, asset), `widgets/harness/harness.ts` (`?crew=1`), `widgets/e2e/builder.e2e.mjs` (3 new
scenarios, the palette lists 20 types); `scripts/shiftcrew-local.mjs` (LOCAL check with screenshots).

Checks: `tsc` clean; vitest 576 passed (553 + crew vectors 10 + shiftcrew 13); `npm run test:e2e` all passed (85);
`npm run build:widgets`; deployed to LOCAL from the worktree (`deploy-node.mjs --go`, the chat relay chain rewritten for
the new prompt; backup `backups/2026-11-19-shiftcrew/`); `node scripts/shiftcrew-local.mjs`: the LOCAL overview
dashboard **"Shift and crew"** (id `dshiftcrew1`, shared, kept): Current shift cards for Mumbai and Pune with the crew,
value cards "On shift: Primary operator", "On shift: Shift manager" (Neha Kapoor) and "Current shift" on Moulding
Machine 1; light, dark, phone (no sideways scroll), the builder's property list, the Viewer (Vera Viewer: the names on
the Pune card, no role wording). Not on the server: the release needs the three widget types and the chat relay chain (server mode of
`deploy-node.mjs`, the prompt changed).
- Help: App UI U-218 (guide "Show the current shift and who is on shift", two questions; clip
  `dashboard-builder-shift-crew` for the end batch). The script's Help check fails on LOCAL at the moment: another
  session (App UI worktree `wt-delivery-appui`) pushed its own Help build over it minutes later; after both branches are
  merged the App UI's help-build / help-content-push / push-widgets --only=imex_help put it back (not pushed from here:
  the coordinator builds Help after the merge).
- **Merged (19 Nov 2026):** `shift-crew` merged into `data-summaries`; tsc clean, vitest 576 passed, `npm run test:e2e`
  all passed (85); `npm run build:widgets` from the merged tree (only the build stamp and esbuild path comments differ)
  and deployed to LOCAL (`deploy-node.mjs --go`: the three widget types, the chat relay chain rewritten); the App UI's
  merged Help on LOCAL (the guide found); `node scripts/shiftcrew-local.mjs` all pass. Not on the server.
- **Server "iMEX - AI Features" (19 Nov 2026, afternoon; Akshay: "Go all"; backups in the App UI's
  `backups/round-19nov-pm/` and this repo's `backups/2026-11-19/`):** `push-widgets-target.mjs
  --only=imex_dbb_launcher,imex_dbb_renderer,imex_dbb_listing --go` (v20 -> v21 each; no hand edits since the 18 Nov push);
  the App UI's `dbb-version-set.mjs --go` (store stamp 2026-11-18T06:21:26.632Z -> 2026-11-19T08:23:03.299Z = the three
  types); `deploy-node.mjs --target=server --go` ("DBB Chat relay (POC)" v9 -> v10, 40 nodes / 71 links, every node
  started): Build LLM request, Parse LLM reply and Error reply updated, the App UI's hook "Playbook AI request?" -> "iMEX
  Playbook AI" (pb-ai-chain.mjs, added on the server) kept, the LLM config asset untouched. Checks: the server's types =
  this dist (a0d9082); as ai@ the palette offers "Current shift" and a value card on Compressor 3 lists Current shift,
  On shift: Primary operator / Secondary operator / Shift manager first (nothing saved).
- **Found (replaced by D-098):** the record `mirror-data/target-chat-chain.json` (the base of the next run) is the MERGED
  chain with the App UI's playbook hook, so the next server run would have removed `Playbook AI request?` / `iMEX Playbook
  AI` (the advice here was to re-run the App UI's `pb-ai-chain.mjs` after it). D-098 makes every chat deploy keep the hook:
  no re-run is needed.

### D-097 Offline first: the Builder's fonts never come from Google (19 Nov 2026; Akshay's standing rule "iMEX must work without internet"; air-gap audit B3 / P4; App UI U-225)
- **Found:** with the internet blocked, `spc`, `alarm_grouping` and `crew` asked `fonts.googleapis.com` for Inter once per
  load: a Builder widget (launcher / listing / renderer) can start before the side menu has installed the app's library
  loader (`window.imxLibs`, App UI U-116), and D-075's `loadFont` then fell back to Google at once.
- **Now (`widgets/src/render/theme.ts`):** no Google address at all. `APP_FONTS` maps the five offered fonts to the app's
  font id and its platform key (`imex-lib-font-inter-v20.css` …, App UI `vendor/manifest.json`). `loadFont` uses the loader
  when it is there; otherwise it waits for it (every 100 ms, up to `FONT_LOADER_WAIT_MS` = 4 s) and then reads the platform
  copy itself (`/api/resource/js_module/tenant/<key>`, then `system`, with the user's token) into a `<style data-imx-lib>`
  (skipped when the loader already put the same file in). No copy anywhere: nothing is added, the CSS font stack shows the
  system font. A new font version in the App UI manifest needs the key here too.
- **Tests:** `widgets/test/offline-font.test.ts` (5: loader present, late loader, platform copy tenant -> system with the
  token, no copy, and no Google Fonts / public CDN address in `src/` or `dist/`). The e2e harness used to download Inter
  from Google (two tests measured its metrics and failed without it): it now installs a stub of the app loader that serves
  the same platform file from `widgets/harness/fonts/imex-lib-font-inter-v20.css` (sha256 = the App UI manifest's, OFL-1.1),
  and `builder.e2e.mjs` fails any test whose page asks Google Fonts or a public CDN. tsc clean, vitest 581, e2e all passed.
- **Other addresses left (checked 19 Nov 2026, all repos):** in the Builder only `scripts/mirror/cdn-map.mjs` (a mirroring
  script, never in the app) and the Gemini address of the chat relay chain (an LLM: online by nature).
- LOCAL: `npm run build:widgets`, `deploy-node.mjs --go` (the three widget types, chat relay chain as before). Server: not
  pushed. No UI change: no Help change. Next: D-098.

### D-098 The chat deploy keeps the Playbook AI hook (19 Nov 2026; found in the server release: the coordinator re-ran App UI `pb-ai-chain.mjs --go` after every chat deploy; App UI U-126, Control Centre CC-041)
- **Found:** App UI `scripts/pb-ai-chain.mjs` hooks Playbooks › Then › "Ask AI" into "DBB Chat relay (POC)" ("Is chat
  request" --False--> "Playbook AI request?" --True--> input "iMEX Playbook AI"; its False / Failure go where the False
  branch went, the role guard). Our deploys build the chain from `DBB_CHAT_CHAIN`, which had no hook: `--chain-only`
  (LOCAL) dropped it every time; `--target=server` dropped it from the second run on: the record
  (`mirror-data/target-chat-chain.json`, the base) holds the hook since 19 Nov, so "unchanged on the server since the base,
  missing in ours" read as ours = remove. Only the full `DBB_DEPLOY` kept it (D-079, copied when it was there).
- **Now:** the hook is part of OUR chain while the rule chain "iMEX Playbook AI" exists. `DBB_CHAT_CHAIN(o, keeper,
  { guardChainId, playbookChainId, live })` adds it through `window.DBB_PLAYBOOK_HOOK` (`deploy-browser.js`): the same
  names, wiring, hook script and input configuration as App UI `hookChat()` (and the installer's `hookPbAi`); the hook
  node's configuration and both layouts are taken from the chain as it is (`live`), so the App UI keeps owning the hook
  script; the input always points at the chain found. Every path looks the chain up: `DBB_DEPLOY` (replaces D-079's copy),
  `deploy-node.mjs --chain-only` and `chat-chain-server.mjs` (`--target=server`). No "iMEX Playbook AI" = no hook, as
  before D-098 (a hook left in the chain would point at a chain that is gone: taken out, and said so).
- **Idempotent:** `--chain-only` compares the chain as it is with what it would write (by node name, `normalise`) and writes
  nothing when they are the same ("No change"). Server mode: `ours` now has `firstNodeIndex: 0`; before, `ours.first` was
  null, never the server's, so every run counted as a change and saved the same chain again.
- **Tests:** `chat-chain-selftest.mjs` +5 (hook wiring, no hook without the chain, live script / layout kept, equal to App UI
  `hookChat()` and "already hooked" there when the App UI repo is on the PC, `DBB_DEPLOY` posts it; server mode: record and
  server with the hook = no change, server with / record without = no change, dropped = put back once then no change, no
  Playbook AI chain = as before). The fake server now returns `firstNodeIndex` like ThingsBoard. Two failures there are
  older than D-098 (they look for "key on DBBLLM-CONFIG." in the Error reply, which D-088 replaced with plain sentences).
- **LOCAL (19 Nov):** chain backed up (`backups/2026-11-19/local-chat-chain-before-D098.json`); `--chain-only --go` with the
  hook = "kept", no change (version 111 unchanged); the pre-D-098 code `--chain-only --go` dropped it (38 nodes / 68 links);
  D-098 `--chain-only --go` put it back (40 / 71, "added"), again = "No change"; App UI `pb-ai-chain.mjs --check`
  "hooked"; server-mode merge pointed at LOCAL (dry) with the hook in the base = "No change" (before D-098: remove both
  nodes). A Builder chat request and a Playbook AI request through the chain each got their reply on the user
  (`dbb_chat_resp` / `pb_ai_resp`, both AI_OFF on LOCAL: no AI call); reply attributes and counters restored.
- **Installer (Control Centre):** no re-export for D-098: `export-package.mjs` strips the hook from the packaged chat chain
  and the installer puts it back with `hookPbAi`, which gives the same nodes and links as `DBB_PLAYBOOK_HOOK` (checked on
  the 5.0 package). The 5.0 package's chat chain is older than D-096 ("Build LLM request": prompt and tool); a re-export
  is due for D-096, not for this.
- Server: not run. The coordinator: `node widgets/deploy/deploy-node.mjs --target=server --go-ahead="iMEX - AI Features"`
  (dry run: the hook "same", "No change" expected), then the same with `--go` only if it shows a change. No UI change: no
  Help change. Next: D-099.
- **Server "iMEX - AI Features" (19 Nov 2026, evening, final 5.0 packaging; Akshay: "Go all"; backups in the App UI's
  `backups/round-19nov-final/` and this repo's `backups/2026-11-19/server-widget-types-1795093898878.json`):** merged into
  `data-summaries` (4d8194f; the D-096 "re-run pb-ai-chain" note replaced by a pointer to D-098); tsc clean, vitest 581,
  `chat-chain-selftest` 18 / 2 (the two older D-088 wording failures noted above). `push-widgets-target.mjs
  --only=imex_dbb_launcher,imex_dbb_renderer,imex_dbb_listing` (with the App UI's eight types in the same run; no hand edit)
  v21 -> v22 each (D-097); the App UI's `dbb-version-set.mjs --go` (store stamp 2026-11-19T08:23:03.299Z ->
  2026-11-19T09:04:48.553Z). `deploy-node.mjs --target=server --go-ahead="iMEX - AI Features"` dry run: "Playbook AI: ...
  its hook (App UI pb-ai-chain.mjs) is part of our chain", server vs base no edit, 40 nodes same, "No change: the server chain
  already is the merged chain" -> no `--go` needed (chain stays v10); App UI `pb-ai-chain.mjs --check` on the server: hooked.
  The Control Centre package carries this chat chain (export of LOCAL, hook left out for `hookPbAi`).

### D-099 The machine page bar's "Analyzer" button is now "Trends" (26 Nov 2026; Akshay, item 22; App UI U-241)

The app's Analyzer page is renamed **Trends** (tabs Charts and Overlays). `renderer.ts`: the machine page bar button
reads "Trends", its tooltip "Open this machine in Trends" (the phone's "Trend" button is unchanged). `core/perm.ts`
(copy of the App UI catalogue): the `analyzer` row's label is "Trends". Internal names stay (`analyzerState` setting,
`analyzerKeys`, key `analyzer`, state `analytics`). e2e reads the new tooltip. `npm test` 581 pass, `npm run test:e2e`
all passed; built and deployed to LOCAL (`deploy-node.mjs --go`, skipAppDashboard).

### D-100 Machine bar always one line with a "More" menu; the Builder's right panel keeps its scroll position (26 Nov 2026; Akshay items 32 and 34; item 33 checked)

**Item 32** ("on some dashboards the buttons at the top fit on one line, for some they go to a second line: uniform
behaviour?"). Cause: the App UI side menu's banner CSS sets the bar to `flex-wrap:wrap` (U-096 / D-071 then aligned the
second line), and the buttons went icon-only by a fixed 1100 px media query, so a long machine name, dashboard name or
shift label ("Afternoon · 2:00 PM-10:00 PM") pushed the time window and buttons to a second line on some dashboards only.
Now (`entries/renderer.ts`):
- Above the phone layout (> 600 px and not `html.imx-mobile`) the bar is **one line** on every dashboard and width
  (overrules the side menu's wrap with a more specific rule). The right-hand group never wraps.
- `fitHead` (ResizeObserver on the bar and each of its parts; MutationObserver for buttons that come and go: the bar
  drawn again, the ticket service answering later, licence / role changes) measures and folds step by step until the bar
  fits: 1 the words "Time window" (clock + value stay), 2 icon-only buttons (tooltips unchanged), 3 the "Updated ..."
  words (the dot keeps them as its tooltip; "Waiting for data…" now has one too), then the buttons one at a time into
  **More** (three dots, the same icon set, tooltip "More actions"): Create playbook, Create ticket, Edit dashboard; then
  the path line (org > site · dashboard) goes (f4, only where it shares the line); then Stops, Trends last. The time window
  never folds; only when everything else is folded may it shrink (fmax). "Fits" = nothing overflows, the controls share
  one line, the title keeps its text (up to 240 px) and the path at least 120 px. The fixed 1100 px / 720 px media
  queries are gone (the measurement decides).
- **More menu** (`openMoreMenu`): one `menuitem` per folded button, in priority order, with the button's icon, words and
  tooltip; a click runs the button itself (same action, same checks); Edit dashboard opens its own menu under More; the
  locked Create ticket (view-only role) is a disabled item with its reason. Keyboard: focus starts on the first item,
  Up / Down / Home / End, Escape or Tab close and return focus to More; a click outside closes; one bar menu at a time
  (shares the Edit dashboard menu's slot, closed when the bar is drawn again or the folded set changes). The app's card
  look, light and dark; no toasts.
- Phone layout (<= 600 px / `html.imx-mobile`): unchanged lines (title, path, then the controls); the controls line folds
  the same way.
- Exports `BAR_FOLD_ORDER`, `BAR_PRIMARY`, `foldOrder`, `openMoreMenu`; `render/icons.ts` `UI_ICON.more`.

**Item 34** ("in the dashboard editor, when border colour, shadow, padding etc. is applied, the menu scrolls to the
top"). Cause: every change redraws the right panel (`renderRight` replaces `.dbb-panel`), so its scroll position was lost.
Now (`builder/builder.ts`): drawn again for the same panel (same tab and widget), it keeps the scroll position and the
control in view: the control just used (or the first one showing) is put back at the same distance from the panel's top
(the app's kit restyles selects a moment after a redraw and moved the content by 4 px), again on the next frame and after
150 ms unless the user has scrolled meanwhile; the focused control is focused again (keyboard users stay on it;
`controlSelector`). Covers the Style tab, the Dashboard (theme) tab, the Widget tab (a full redraw) and the Colours tab
(after its async fill). Another tab or another widget still starts at the top.

**Item 33** ("the Analyzer button should now say Charts"): kept as **Trends** (D-099, commit 1a97ff8: the button opens
the Trends page, whose tabs are Charts and Overlays). Built into the library and shown on LOCAL (bar at 1920 px: "Trends",
tooltip "Open this machine in Trends"; in More at narrow widths as "Trends").

Checks: `tsc` clean; vitest **585 passed** (39 files; new `widgets/test/bar-fold.test.ts`: fold order, `controlSelector`);
`npm run test:e2e` all passed (new: "D-100 (item 32)" bar fold / More menu / keyboard / Trends from More; "D-100 (item
34)" Style / Dashboard / Widget tab controls keep the scroll; the D-063 test reads visible buttons only and checks one
line at 1100 px instead of icon-only); built and deployed to LOCAL (`deploy-node.mjs --go`, skipAppDashboard).
LOCAL checks (admin, app dashboard, Compressor 1 and Moulding Machine 1, light and dark): one line (64 px high, nothing overflowing) at 1920 / 1440 / 1280 / 1024; 1920: all five buttons with words; 1440 / 1280: icon-only, nothing folded; 1024: Compressor 1 folds Create ticket and Create playbook, Moulding Machine 1 (long name, shift label) also Edit dashboard and the path; 390 (phone layout): Compressor 1 shows Trends + More, Moulding Machine 1 only More with the shortened shift chip. More opens with focus on its first item, Escape closes it and gives focus back to More; no page errors.
Editor on LOCAL (Builder from Compressor 1, nothing saved): Style tab border colour, shadow, padding, corner radius, value
font, border by keyboard (focus kept on "Thick"); Dashboard tab shadow, card colour, density: scroll position and control
position unchanged in light and dark (before the fix: back to 0).
Help: the machine page Help article should mention the More menu (App UI Help content; not changed here).

### D-101 One Alarm rules role row with personal / everyone actions; the old rows merged (26 Nov 2026; Akshay item 35; App UI U-248)

The App UI's role catalogue has ONE **Alarm rules** row (`alertrules`, states `alert_management` and `custom_alert`,
actions `alertrules.personal` "Add and change personal rules", `alertrules.everyone` "Change rules that tell everyone",
`alertrules.export`) in place of Default rules (`alertrules.default`) and Custom rules (`alertrules.custom`).
`widgets/src/core/perm.ts` follows: the row (parent "Alarm rules" as before), a MERGE step next to the U-120 split
(exported `upgrade(perms, ticks)`, used by `cleanRole` (perms and actions), `effective` (perms and ticks) and `newKeys`:
a stored role with no `alertrules` level takes it from the old rows, D Full -> Full; C Full -> View + personal + everyone
(+ export if D was View with Export); D or C not hidden -> View (+ export as before); neither -> Hidden; the old keys stay
stored; `newKeys` never lists `alertrules`), Supervisor template `alertrules` Full. `BASE_KEYS` unchanged.
`widgets/test/perm-vectors.json` is the App UI's new file (byte for byte); `perm.test.ts` label check updated. No other
Builder source reads the old keys (`widgets/harness/harness.js` is the e2e build output; `mirror-data/` are snapshots).
Checks: `tsc` clean; vitest 585 passed (39 files). Nothing built or deployed.
