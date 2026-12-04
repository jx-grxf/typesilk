# Friends, presence and quick match

Decided with Johannes on 2026-12-04. Built in four phases on `feat/friends`, each with tests.
Nothing reaches the production D1 or the live worker without his go-ahead.

## Decisions

| Topic | Decision |
| --- | --- |
| Profile visibility | Friends see your profile. Public for everyone stays opt-in. Existing accounts are asked once. Nobody is switched to public. |
| Why not public by default | The privacy policy promises "off until you turn it on", and GDPR Art. 25(2) wants personal data kept from an open audience unless the person acts. Accepting a friend is such an act; a silent switch is not. |
| Friendship | Mutual: a request, then an accept. |
| Adding | Exact username, an invite link, a button on `/u/name`, a button after a race. |
| Username lookup | Exact name only, answers "not found" for a wrong one. No suggestions, so names can't be listed. |
| Invite link | `typesilk.com/friends/<code>`. A signed-in visitor who confirms becomes a friend at once; sharing the link was the owner's consent. The owner can make a new code, which kills the old one. |
| Presence | Friends see online, racing or typing. A setting turns it off. Only while typesilk is open; no web push. |
| Live invites | "race" on a friend opens a room and sends the code. The friend sees a notice in any open typesilk page; it waits while a run is going. |
| Quick match | Signed-in accounts only. A plain queue per language with an honest waiting state and a cancel. No bots or ghosts. |
| Friends views | Friends tab on the leaderboard (today's daily and the all-time bests), a race record against each friend, a shared friend streak. Weekly league and activity feed wait. |
| Where in the UI | A people icon next to the profile chip, with the number of open requests, leads to `/friends`. `/race` gets quick match and "friends online". The nav stays at five entries. |
| Architecture | Cloudflare only. Friendships, requests, cards and days in D1. One Durable Object per signed-in user for presence and invites, one per language for the queue, both on the WebSocket Hibernation API. |

## Data (migration `0006_friends.sql`)

- `friends (user_id, friend_id, created_at, wins, losses)`, one row per direction, written in pairs
  in one batch. PK `(user_id, friend_id)`, index on `friend_id`. `wins`/`losses` are races
  `user_id` won or lost against `friend_id`.
- `friend_requests (from_id, to_id, created_at, declined_at)`. PK `(from_id, to_id)`, index
  `(to_id, created_at)`. A request the other side already sent turns into a friendship. A declined
  request stays for 30 days, so the sender can't ask again and still sees it as pending.
- `users.friend_code TEXT UNIQUE` (8 chars from the race alphabet, made on first use),
  `users.show_presence INTEGER DEFAULT 1`, `users.visibility_asked_at INTEGER`.
- `user_days (user_id, day)` PK both, filled from each profile push (the last 7 days of the
  pushed share) and backfilled in the migration with `json_each` over `profile_shares`.
- `profile_cards (user_id PK, level, streak_days, last_day, words, updated_at)`, rewritten on each
  profile push from the merged stats, so a friends list never merges profiles.
- Limits: 200 friends, 50 open outgoing requests. Account deletion removes all of these rows in
  the existing batch in `worker/account.ts`.

## API (all under `/api`, signed in, username required)

| Route | Does |
| --- | --- |
| `GET /friends` | Friends with card, presence, record and friend streak; incoming and outgoing requests; own code. |
| `POST /friends/requests` `{username}` | Request by exact name: `not_found`, `self`, `already_friends`, `limit`, or 200. |
| `POST /friends/requests/:username/accept` · `/decline` | Answer an incoming request. |
| `DELETE /friends/:username` | Unfriend, both rows. |
| `GET /friends/code/:code` | Who owns this invite code (name, display name, level), for the confirm screen. |
| `POST /friends/code/:code` | Become friends through the code. |
| `POST /friends/code` | Make a new code. |
| `POST /friends/invite` `{username, code}` | Send a race invite through the friend's hub. |
| `GET /friends/board/daily/:daily/:language` · `/friends/board/:mode/:length/:language` | The boards limited to you and your friends, never edge-cached. |
| `GET /live` (WebSocket) | Your hub: presence of friends, invites, request counts. |
| `GET /match/:language` (WebSocket) | The quick match queue. |
| `POST /me/visibility` `{public}` | Answers the one-time question and sets `public_profile`. |

Signed-in GETs must not spend the 30/min write budget: a `signedInRead` middleware that skips the
per-user write limit.

`/u/:name` keeps its shared edge cache for public profiles. For a private one it checks the
viewer's session and friendship and then answers uncached with `no-store`; everyone else still
gets the same 404.

## Durable Objects

- `UserHub`, `idFromName(userId)`. Accepts the user's sockets with `state.acceptWebSocket`. On
  the first socket it loads the friend list and tells each friend's hub "online"; on the last
  close "offline". Status changes (idle, typing, racing) are sent by the page on change only,
  never per key. Messages to the page: `presence`, `invite`, `invite-declined`, `requests`.
- `MatchQueue`, `idFromName(language)`. Each waiting socket carries `{userId, name, wpm,
  joinedAt}` as its attachment. It pairs the closest speeds, widening the allowed gap by 5 wpm
  every 5 s through an alarm, never pairs an account with itself (two tabs), and tells everyone
  waiting how many are in the queue. A match opens a race room with `{quick: true}`, which
  starts the countdown as soon as both have joined, and sends both the code.
- `RaceRoom` gains the players' user ids and usernames, so the results can offer "add friend"
  and a finished race between friends updates `wins`/`losses`.
- `wrangler.jsonc`: bindings `HUB` and `MATCH`, migration tag `friends` with both as new SQLite
  classes, `/friends/*` in `run_worker_first`.

## Pages

- `/friends` (`friends.html`): add by name, your link with copy and "new link", requests, the
  list (online dot, status, card, friend streak with the flame, record, "race"). Signed out, it
  explains sign-in. `/friends/<code>` is the same page in confirm mode.
- Top bar on every page: the people icon with the request count, filled by `chrome.ts` from the
  hub. A small notice component for invites, bottom right, in the glass of the other overlays.
- `/race`: quick match block (language, search, cancel, how many are waiting) and friends online
  with "race". Results: "add friend" next to a signed-in opponent who isn't one yet.
- `/daily`: a third tab "friends" next to daily and all time.
- `/u/name`: "add friend" or "friends" state.
- First signed-in visit after the update, and after choosing a name: one dialog, "Who sees your
  profile?", with "friends only" and "everyone". The choice is stored with `visibility_asked_at`.
- Settings: "show friends when I'm online".

## Privacy texts

`privacy.html` and `datenschutz.html` gain: friend lists and requests, what friends see, invite
codes, presence and how to turn it off, race records between friends, quick match. The private
processing record in `docs/private/` gets the same entries.

## Phases

1. Friends and visibility: migration, friend API, `/friends`, top bar icon, add from `/u` and
   race results, friends see profiles, the one-time question, privacy texts.
2. Presence and invites: `UserHub`, `/api/live`, notices, the presence setting.
3. Quick match: `MatchQueue`, quick rooms, the `/race` block.
4. Friends board, records, friend streak.
