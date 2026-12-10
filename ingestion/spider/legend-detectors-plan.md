# Plan: align spider detectors with the legend

Source of truth for categories and glyphs: `apps/web/content/legend.html`
(from `legend.md`). This plan covers what the spider must learn to detect, and
the supporting schema/UI work. Nothing here is implemented yet.

Hard rules that still apply: the spider never writes `channels.status='absent'`;
ingestion writes `origin='import'`; candidates go to `candidate_links` for scribe
triage, not straight into `channels`.

## 1. Gap analysis

| Legend item | Current detector | Gap |
|---|---|---|
| Laws & Policies | none in spider (`policyUrl` is hand/other-sourced) | Out of scope here unless wanted; note only |
| Budget | `budgetDetector.ts` | none |
| Agendas & Minutes | `agendaDetector.ts` | none |
| Calendar | `calendarDetector.ts` | none |
| **Announcements** | none; `alertDetector.ts` actively *discards* `/alert/` URLs, `detector_common.yaml` rejects "Announcement"/"Alert"/`CivicAlerts` | New detector; conflicts with the alert filter (see 2.1) |
| **Directory** | none | New detector (staff/officials/"Contact Us"/"Town Board" member pages) |
| Projects | none (no backing field/table) | Detector blocked on a `projects_url` field; see 5 |
| Facebook page / YouTube / Bluesky / X | `channel_detector.yaml` has facebook_page, twitter, youtube, instagram | **Bluesky missing**; Instagram is detected but not in the legend |
| Email newsletter | `newsletter` (substack, mailchimp, list-manage, constantcontact) | Add CivicPlus Notify Me, Granicus govDelivery, Constant Contact variants |
| **Text alerts** | none; swallowed by `alertDetector` | New rules (Nixle, CivicReady, Everbridge, Rave, Swift911, CodeRED, Regroup, "Text … to 12345") |
| Facebook group | `facebook_group` | none |
| Slack / Discord | one merged platform `discord_or_slack` | Split into `slack` and `discord` (the glyph layer already treats them separately) |
| **Email discussion list** | none | New rules (groups.google.com, groups.io, mailman `/mailman/listinfo`, listserv, yahoogroups legacy) |
| **Forum** | none | New rules (Discourse, Nextdoor?, phpBB/vBulletin paths, `/forum`, `/community`) — see open question |

## 2. Detector work

### 2.1 Announcements and the alert filter
`looksLikeAlertLink` (`/alert/i`) runs first in `crawlSeed.ts` (lines ~490–602) and drops
anything alert-shaped before classification. Announcements (`CivicAlerts.aspx`,
`/news`, `/announcements`, `/notices`) and Text alerts (`/alerts`, Nixle, Notify Me)
are exactly what that filter hides. Plan:

1. Replace the blanket filter with a classifier, `alertDetector.ts` →
   returns `'announcements' | 'text_alerts' | 'noise' | null`.
   - `text_alerts`: vendor domains above, plus anchor text matching "text alerts",
     "sms", "text message", "text to subscribe".
   - `announcements`: CivicPlus `CivicAlerts.aspx` / `/AlertCenter.aspx`,
     `/announcements`, `/news-flash`, `/notices`, `/public-notices`.
   - `noise`: everything else alert-shaped (weather widgets, "Sign up for Alerts"
     with no recognizable target) — current behavior, preserved.
2. Move patterns into a new `alert_detector.yaml` (like `channel_detector.yaml`) so
   they are tunable without code changes.
3. Keep the `detector_common.yaml` `reject` entries ("Announcement", "Alert",
   `CivicAlerts`): they stop the *board/budget* detectors from claiming these links,
   which is still right. The new classifier runs *before* them and claims the link first.
4. Announcements is a Key Resource (a URL on the body), not a channel: candidate
   `link_type = 'announcements'`.
5. Text alerts is a channel: `kind=broadcast`, `platform='sms'`.

### 2.2 Channel rules (`channel_detector.yaml`, `classifier.ts`)
- Add `bluesky.app/profile/` → broadcast / `bluesky`.
- Split `discord_or_slack` into `discord.gg/`, `discord.com/invite` → `discord`;
  `slack.com/`, `.slack.com` → `slack`.
- Newsletter: add `public.govdelivery.com`, `service.govdelivery.com`, `/list.aspx` /
  `NotifyMe.aspx` (CivicPlus), `us*.list-manage.com`, `eepurl.com`.
- Add `sms` (broadcast) rules per 2.1.
- Add `email_list` (community): `groups.google.com/g/`, `groups.io/g/`, `/mailman/listinfo`,
  `/mailman3/`, `lists.` subdomains, `listserv`.
- Add `forum` (community): `discourse.`, `/forum`, `/forums`, `phpbb`, `vbulletin`,
  `reddit.com/r/`? (decide in open questions).
- Extend `PROFILE_NAME_PLATFORMS` in `classifier.ts` with `bluesky`, and make
  `extractHandle` cope with `bluesky.app/profile/<handle>` (the `profile` segment must go
  in `NON_HANDLE_SEGMENTS`). Community platforms (`email_list`, `forum`, `slack`, `discord`)
  stay unchecked, like discord/slack today.
- Add `SHARE_WIDGET_RE` coverage for any new share-button URL shapes (bsky share intent).

### 2.3 Directory detector
New `directoryDetector.ts` modeled on `calendarDetector.ts` (URL + anchor-text patterns):
`/directory`, `/staff`, `/departments`, `/officials`, `/elected-officials`,
`/town-board`, `/contact-us` (low confidence). Needs a `reject` for single-person bio
pages and department-specific pages (`/police/staff`). Confirm with a verification fetch
like `verifyBudgetPage` only if precision is poor in the first run.

## 3. Schema and shared types

- `channels.platform` is free text, so `sms`, `email_list`, `forum`, `slack`, `discord`
  need no migration. `channel_kind` already has `broadcast`/`community`.
- The legend subdivides Broadcast into *Posted* vs *Enrolled*. That is derivable from
  platform, so don't add a column; add a small `PLATFORM_MODE` map in `packages/shared`
  (`posted`: facebook_page, youtube, bluesky, x; `enrolled`: newsletter, sms) so the UI and
  detectors share it.
- `candidate_links.link_type` needs two new values: `announcements`, `directory`
  (check the check-constraint/enum near `schema.sql:727`). Both are URL-bearing resources;
  decide where they land on approval (see 4).
- Announcements/Directory need a home: either `bodies`/`jurisdictions` columns
  (`announcements_url`, `directory_url`, matching `agenda_url`/`minutes_url`) or the generic
  resource table if one exists. Recommend columns, for consistency with the current pattern.
  Must go through `field_policies` so `can_edit_field` governs them.

## 4. UI glyphs

Chosen Tabler icons (already shown in the legend):

| Item | Icon | Color |
|---|---|---|
| Announcements | `ti-speakerphone` | `#5a686e` (resource gray) |
| Directory | `ti-address-book` | `#5a686e` |
| Text alerts | `ti-device-mobile-message` | `#5a686e` |
| Email discussion list | `ti-mails` | `#5a686e` |
| Forum | `ti-message-dots` | `#5a686e` |
| Facebook group | `ti-users-group` | `#1877F2` |

Work:
- `ResourceGlyphs.tsx`: add Announcements and Directory (props `announcementsUrl`,
  `directoryUrl`; wire through `geoPayload.ts`/`geoTypes.ts`).
- `ChannelGlyphs.tsx`: add `sms`, `email_list`, `forum`, `facebook_group` to
  `PLATFORM_GROUPS`; `email_list`, `forum`, `facebook_group` join `COMMUNITY_KEYS`
  (hidden for general-purpose governments via `hideCommunity`). Newsletter currently has no
  glyph at all, because the existing `ti-mail` is the body's contact email; give newsletter
  its own (`ti-news`) and update the legend to match.
- Row-density check: the legend lists ~20 glyphs; `.glyphs` is `nowrap` and the entity list
  has one row per child. Consider showing only present glyphs plus a fixed core set, or
  moving the long tail to the entity page.
- Legend Directory/Projects/Announcements icons are currently legend-only until the above
  lands, so the legend leads the rows for now.
- Keep `legend.html` the single reference; it should import nothing, but a test that every
  `ti-*` class in the legend exists in the components (or vice versa) would catch drift.

## 5. Suggested order

1. Channel rules and tests (2.2), the cheapest win; extend `classifier` tests.
2. Alert classifier (2.1) with `alertDetector.test.ts` cases for each of the three outcomes,
   plus a regression test that weather/noise links are still dropped.
3. Schema: `link_type` values, `announcements_url`, `directory_url`, `field_policies`.
4. Directory detector (2.3).
5. UI glyphs (4) and the density decision.
6. Projects detector, only after a `projects_url` field/table exists (Projects glyph is
   currently always faint).

## 6. Open questions

- Is Nextdoor / Reddit a "Forum"? Leaning no for Nextdoor (not controlled by the body), and
  yes for a body-run Discourse. Reddit communities are resident-run, so the same
  "affiliated vs. unaffiliated" problem as `affiliation_hints`.
- Should Announcements be one URL per body, or many (an RSS/news feed vs. each notice)? Plan
  assumes one index URL.
- Laws & Policies: add a spider detector (eCode360, Municode, Amlegal are already in
  `vendor_detector.yaml` as `code_publishing`) or keep it manual?
- Legend calls it "Email discussion list" with "listserv" in the description; code should use
  `email_list` as the platform key, and the spelling "listserv" in prose.
