# Telly backend

The server the Telly clients talk to. It owns the accounts, the playlists and
the provider credentials; the apps own the picture on the screen.

    Native app --HTTPS--> this server --> SQLite + your IPTV sources

Runs on a PC on your network today and moves to a VPS unchanged: the clients
only ever know an API endpoint, so relocating the server is a setting rather
than a rewrite.

> **Nothing in Movies or Series?** [RUNNING.md](../RUNNING.md) is the page for
> that: how to start the server, open the app *from* it, add your folders and
> scan. The short answer is that the catalogue is SQLite on your PC, so the app
> has to be opened from your PC — `http://your-pc:8080/telly/`, which the
> server now serves itself.

## Getting started

    cd telly/server
    npm install
    node bin/telly-admin.js create-admin youradmin 'a good password'
    node bin/telly-admin.js add-user john 'johns password' 3
    node bin/telly-admin.js add-source "House playlist" m3u_url https://example.com/playlist.m3u
    node bin/telly-admin.js sync 1
    node bin/telly-admin.js assign john 1
    npm start

Then point the app at `http://your-pc-ip:8443`. `npm test` runs the suite.

### The rest of it

    # films, box sets and recordings off this PC's own disk
    node bin/telly-admin.js add-media Films  movies     "C:\\Media\\Movies"
    node bin/telly-admin.js add-media TV     series     "C:\\Media\\TV"
    node bin/telly-admin.js add-media Recs   recordings "C:\\Media\\Recordings"
    node bin/telly-admin.js scan

    # a programme guide
    node bin/telly-admin.js add-epg "UK guide" https://example.org/epg.xml
    node bin/telly-admin.js sync-epg 1

    # the whole catalogue back out as one playlist
    node bin/telly-admin.js export > telly.m3u

    node bin/telly-admin.js list        # everything, with its last error if it has one

    # what is registered to an account, and freeing a slot
    node bin/telly-admin.js devices john
    node bin/telly-admin.js remove-device john 4

After the first run the server refreshes playlists, guides and media folders on
its own — every five minutes it looks for anything due.

## What it is responsible for

| | |
|---|---|
| Accounts | users, roles, enable/disable, expiry dates, password resets |
| Sessions | opaque access + refresh tokens, rotation, revocation |
| Devices | three registered devices per account by default, removable by the customer or an admin |
| Entitlement | which sources and which sections of the app each user may open |
| Playlists | fetching and parsing M3U and Xtream, cached as channel rows |
| Metadata | channels, categories, live/movie/series, search |
| Profile | favourites, recently watched, per-user settings |
| Playback | short-lived signed tickets, so credentials stay here |
| Personal media | folders on this PC scanned in place: films, series, seasons, episodes, recordings |
| Programme guide | XMLTV downloaded, parsed, matched on tvg-id and served as now/next |
| Refreshing | each source on its own interval, with backoff, and never emptying a catalogue on a failure |

## Security

- **Passwords** are stored as scrypt hashes with a per-user salt, and the
  parameters are recorded per row so they can be raised later without locking
  anybody out. A missing username costs the same time as a wrong password, so
  the two cannot be told apart by watching the clock.
- **Tokens** are random and opaque, stored only as SHA-256 hashes. Refreshing
  rotates both tokens, so a stolen refresh token is good once at most, and
  revoking a session is a single row update.
- **Provider credentials never leave this process.** The apps get a channel id;
  playback goes through a signed ticket bound to one user, one device and one
  channel, valid for five minutes.
- **Authentication is opt-in per route**, so a route that forgets to ask is a
  route that does not exist rather than one that is open by accident.
- **Input is validated** by JSON schema at the edge, before any work happens.
- **Rate limiting** on sign-in and on the API generally.
- **Other websites are kept out by default.** Under `NODE_ENV=production` a
  browser page on another origin may call the API only if
  `TELLY_CORS_ORIGINS` names it. See [Browser origins](#browser-origins-cors).
- **A client-provided path is never trusted, because there is no way to send
  one.** Nothing in the API takes a filesystem path: a client holds a movie id
  or an episode id, the server looks the row up in SQLite, and before anything
  is opened the path on that row is resolved and checked to be inside a
  configured media folder. The check is on a boundary, not a prefix, so
  `/srv/media-private` does not pass because `/srv/media` was approved, and a
  row pointing at `/etc/passwd` — through a bad import, a renamed folder or a
  symlink inside a media folder — is refused with a 403 rather than served.
  Artwork goes through the same check.
- **Errors say one thing to a person and nothing to an attacker**: a fixed
  shape, a message fit for a television, and never a stack trace.

## The API

    GET    /api/v1/health                     is anyone there, and is it set up
    POST   /api/v1/auth/login                 username + password + device
    POST   /api/v1/auth/refresh               rotate both tokens
    POST   /api/v1/auth/logout
    GET    /api/v1/me                         profile, sections, playlists, devices
    GET    /api/v1/me/devices                 DELETE /api/v1/me/devices/:id
    GET    /api/v1/me/favourites              PUT|DELETE .../favourites/:channelId
    GET    /api/v1/me/recent                  POST .../recent/:channelId
    GET    /api/v1/me/settings                PUT /api/v1/me/settings
    GET    /api/v1/playlists                  POST /api/v1/playlists/:id/refresh
    GET    /api/v1/categories?kind=live
    GET    /api/v1/channels?kind=&group=&search=&country=&language=
                              &health=&sort=&page=&limit=&offset=
    GET    /api/v1/channels/:id               one channel
    PUT    /api/v1/channels/:id/hidden        hide it for this account only
    DELETE /api/v1/channels/:id/hidden        and show it again
    GET    /api/v1/channels-hidden            what this account has hidden
    GET    /api/v1/countries                  what the line-up declares
    GET    /api/v1/languages

    GET    /api/v1/movies?search=&year=&genre=&limit=&offset=
    GET    /api/v1/movies/:id
    GET    /api/v1/series?search=             with season and episode counts
    GET    /api/v1/series/:id                 and its seasons
    GET    /api/v1/series/:id/seasons         seasons on their own, as records
    GET    /api/v1/series/:id/episodes?season=
    GET    /api/v1/episodes/:id               one episode, for a deep link
    GET    /api/v1/recordings?search=
    GET    /api/v1/search?q=                  channels and the personal library at once
    GET    /api/v1/favourites                 the same list as /me/favourites
    GET    /api/v1/epg                        now and next across the line-up
    GET    /api/v1/epg?tvgId=&from=&to=       one channel, one window
    GET    /api/v1/art/:kind/:id              a poster, by id — never by path

    POST   /api/v1/stream/:id/ticket                  a live channel
    POST   /api/v1/stream/media/:kind/:id/ticket      a file on this PC
    GET    /api/v1/stream/media/:kind/:id?ticket=     with byte ranges

  Administrator:

    GET    /api/v1/catalogue/movies?search=&provider=&genre=&year=&country=
                              &language=&minRating=&playable=&sort=&page=&limit=
    GET    /api/v1/catalogue/movies/:id        with every provider that has it
    GET    /api/v1/catalogue/series            and /:id, /:id/seasons, /:id/episodes
    GET    /api/v1/catalogue/episodes/:id
    GET    /api/v1/catalogue/search?q=         one query, over the canonical rows
    GET    /api/v1/catalogue/facets?kind=      what the filter menus offer
    GET    /api/v1/catalogue/counts

  No sign-in, because a browser cannot put a token on an <img>:

    GET    /api/v1/catalogue/art/:id/:sig      a cached poster, by signed id
    GET    /api/v1/catalogue/art/placeholder/:kind?title=
                              a plain generated poster, for a client that
                              wants an image URL rather than nothing

    POST   /api/v1/stream/catalogue/:kind/:id/ticket?source=&provider=
                              play this work; answers local, direct or WEB_ONLY

  Administrator:

    GET    /api/v1/admin/providers             each one, with what it permits
    GET    /api/v1/admin/providers/:id         and its import history
    PUT    /api/v1/admin/providers/:id/enabled {enabled} — refused with a
                                               reason where none is permitted
    PATCH  /api/v1/admin/providers/:id         delays, concurrency, interval
    POST   /api/v1/admin/providers/:id/refresh
    POST   /api/v1/admin/providers/refresh     all of them
    GET    /api/v1/admin/providers/imports     the import log
    GET    /api/v1/admin/catalogue/reviews     possible duplicates
    POST   /api/v1/admin/catalogue/reviews/:id {decision: merge|reject}
    POST   /api/v1/admin/catalogue/merge       {kind, keep, drop}
    GET    /api/v1/admin/catalogue/artwork     what has a poster, and from where
    POST   /api/v1/admin/catalogue/artwork     {limit, kinds} — run a pass now
    POST   /api/v1/admin/catalogue/artwork/prune

    GET    /api/v1/admin/sources              POST, PATCH, DELETE
    POST   /api/v1/admin/sources/:id/sync
    GET    /api/v1/admin/sources/builtin      the country lists Telly can set up
    POST   /api/v1/admin/sources/builtin      {enable:[keys]} — the exact set
    POST   /api/v1/admin/sources/:id/health   check that source's channels
    POST   /api/v1/admin/sources/:id/refresh-and-check
    GET    /api/v1/admin/health-summary       working / unavailable, per source
    POST   /api/v1/admin/check-stream         {url} — one address, on its own
    GET    /api/v1/admin/sources/export.m3u   the catalogue as a playlist
    GET    /api/v1/admin/media-roots          POST, PATCH, DELETE
    POST   /api/v1/admin/media-roots/:id/scan and /media-roots/scan for all
    POST   /api/v1/admin/library/scan/:kind   movies | tv | recordings | all
    GET    /api/v1/admin/library/scan?id=     how a scan is going, or the last
    GET    /api/v1/admin/library/unmatched    files it would not guess at
    GET    /api/v1/admin/epg-sources          POST, PATCH, DELETE
    POST   /api/v1/admin/epg-sources/:id/sync
    POST   /api/v1/admin/refresh              one pass now, rather than waiting
    POST   /api/v1/stream/:id/ticket          a signed, short-lived playback URL
    GET    /api/v1/stream/:id?ticket=...      redirects (or proxies) to the stream
    /api/v1/admin/*                           users, devices, sources, audit

## Moving to a VPS

Nothing in the code assumes a location. Copy the directory, bring `data/` if
you want the accounts, set `TELLY_SECRET`, and put TLS in front of it
(`TELLY_TRUST_PROXY=true` behind a reverse proxy). Set `NODE_ENV=production`,
which turns off the home-network CORS allowance. Change the endpoint in the
app. The SQL is deliberately portable: swapping SQLite for Postgres is a driver
change, not a redesign.

### Browser origins (CORS)

The app this server serves shares its origin, and native apps have none, so
neither needs any of this. It is for a browser page hosted somewhere else.

    NODE_ENV=production
    TELLY_CORS_ORIGINS=https://portal.example.com,https://www.example.com

| | `TELLY_CORS_ORIGINS` set | unset |
|---|---|---|
| `NODE_ENV=production` | only those origins | none |
| anything else | those, plus this machine and the home network | this machine and the home network |

An entry is a scheme, a host and an optional port. The server refuses to start
on a wildcard or a malformed entry. CORS decides what a *browser* lets another
site read; signing in is still what protects the API.

**Changed:** every origin used to be allowed. A copy of the app on another
public address, GitHub Pages included, now has to be listed.

## Devices

An account has a number of registered devices, three unless
`TELLY_DEFAULT_MAX_DEVICES` or the account says otherwise. A device registers
the first time it signs in and stays registered.

- Signing out, being switched off or a session expiring **does not** free a slot.
- A registered device can always sign in again without using another.
- At the limit, a new device gets `409 device_limit` until one is removed with
  `DELETE /api/v1/me/devices/:id`, by an administrator, or with
  `telly-admin.js remove-device`.
- Somebody full up and signed out everywhere is shown their devices when they
  sign in, once the password is right, and picks one to replace
  (`removeDevice` in the login body).
- Removing a device ends its sessions, and that key is never accepted again:
  `403 device_removed`. The apps offer *Add this device again*, which makes a
  new key, needs the password, and uses a place like any new device.
- The count and the insert share one write transaction, so simultaneous
  sign-ins cannot exceed the limit.

## Subscriptions

Seven days free with a card, then £19.99 a year through Stripe until cancelled.
**It is off** until it is set up, and has only been run against a stand-in for
Stripe, not against Stripe itself.

### Setting it up

Do all of this in Stripe's test mode first.

1. In Stripe, create a product with a price of £19.99 GBP, recurring yearly.
2. Turn on the customer portal, and allow customers to cancel at the end of
   the period and update their card.
3. Turn on Stripe's trial-ending reminder emails.
4. Add a webhook to `https://your-server/api/v1/billing/stripe/webhook` for
   `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed` and
   all the `customer.subscription.*` events.
5. Set these and restart:

        TELLY_STRIPE_KEY=sk_test_...
        TELLY_STRIPE_WEBHOOK_SECRET=whsec_...
        TELLY_STRIPE_PRICE=price_...
        TELLY_PUBLIC_URL=https://your-server

A live key does nothing until `TELLY_STRIPE_LIVE=true`. The log says why if
billing is off when only some of it is set.

### How it behaves

    GET  /api/v1/billing                   what the account has, and the plan
    POST /api/v1/billing/checkout          {accept: true} -> {url} on Stripe
    POST /api/v1/billing/portal            -> {url}, to change card or cancel
    POST /api/v1/billing/stripe/webhook    Stripe only; signature required

- Cards are entered on Stripe's pages and never reach this server.
- Access comes only from what Stripe reports. An event is a prompt to read the
  subscription afresh, so repeats and late arrivals do no harm.
- The price is checked against £19.99 a year before anybody is sent to pay.
- One trial per account, and an open checkout is reused rather than doubled.

| Subscription | Can play |
|---|---|
| trialing, active | yes |
| cancelled, period still running | until it ends |
| renewal failed | 7 days (`TELLY_BILLING_GRACE_DAYS`) while Stripe retries |
| ended, unpaid, paused, incomplete | no: `402 subscription_required` |
| never had one | yes, unless disabled or expired |
| administrator | yes |

Only playback is refused. Signing in still works, so somebody can renew. The
"never had one" row is what keeps accounts made by hand working.

**Refunds and disputes** do not change access by themselves. Cancel the
subscription in Stripe as well, and it ends here. An account with a running
subscription cannot be deleted until that is done.

## Customers and sign-up

`TELLY_SIGNUP=true` turns the server into a service. The app it serves then
asks for an account before anything else, and offers no channels of its own.
It stays shut, with the reason in the log, until payments work and
`TELLY_TERMS_URL` and `TELLY_PRIVACY_URL` are set.

    POST   /api/v1/auth/signup         {email, password, acceptTerms: true, device}
    GET    /api/v1/me/playlists        names only
    POST   /api/v1/me/playlists        {kind: m3u_url|xtream, url, username, password}
    GET    /api/v1/me/playlists/:id    with its address; needs a subscription
    DELETE /api/v1/me/playlists/:id
    POST   /api/v1/me/password         {current, next}
    POST   /api/v1/me/close            {password}; deletes the account

- **A customer reaches `/me`, `/billing` and `/auth`, and nothing else.** The
  channels, films and folders on the server belong to the household. The rule
  is a list of what is allowed, in `plugins/auth.js`, so a new route is closed
  to customers unless it is added there.
- **Accounts an operator makes are not customers.** They need no subscription
  and work as they always did, on the same server.
- **Playlist addresses are encrypted** under a key from `TELLY_SECRET` or
  `data/secret.key`. Lose it or change it and saved playlists cannot be read
  again, so back it up with the database.
- **The server never fetches a customer's playlist.** Their own devices do.
- An account can be deleted once its subscription is cancelled.

### Upgrading

1. Stop the server and copy the whole `data/` folder somewhere safe.
2. Update the code, run `npm ci`, and start the server. Migrations run once,
   on their own, and a failed one is rolled back.

- `009_commercial.sql` and `011_billing_accounts.sql` only add tables.
- `012_customers.sql` adds a table and three columns. No existing account
  becomes a customer.
- `010_three_devices.sql` raises accounts allowed fewer than three devices to
  three. Accounts allowed more keep what they have.
- **Old devices now count.** Every device an account signed in on and never
  removed is still registered. They keep working, even above the limit, but a
  new one has to replace one of them.

To go back, restore the copy of `data/` with the old code.

## What is not built yet

- **Email.** Nothing is sent, so an address is not confirmed and a forgotten
  password needs an administrator to reset it. Needed before a public launch.
- **Paying inside the Android app.** Google Play has its own rules for that.
  The Android app says when a subscription has ended and offers no payment.
- **The Android app insisting on an account.** It plays a customer's saved
  playlists once they sign in, but still takes a playlist on its own, because
  there is no public server yet for it to point at.

- **A metadata provider.** Titles, years, seasons and episodes come from the
  filenames and the folders above them, and the technical details from
  ffprobe. The columns a provider would fill — description, genre, poster —
  exist and are optional, so adding TMDB later is a service, not a migration.
  Nothing requires an external service to work.
- **Most of the admin web panel.** Media folders, scanning, IPTV sources,
  catalogue providers and the duplicate review are in the app's Settings
  screen; users, devices and the audit log are still `bin/telly-admin.js`
  from a terminal.
- **Four of the five requested catalogue providers have no importer**, because
  none of them publishes an interface a third party may read. This is a
  finding, not an omission — see [PROVIDERS.md](../PROVIDERS.md).

## Personal media

A media folder is a path on this PC and a kind:

    node bin/telly-admin.js add-media Films movies "C:\Media\Movies"

A scan walks it and records what it finds. **The files are never copied and
never moved**, and nothing is written into the folder. `C:\Media\Movies` stays
exactly as it was; SQLite learns where each file is, what the name says about
it, and how big it is.

What the names are read for:

| | |
|---|---|
| Films | `Arrival (2016)/Arrival.2016.1080p.BluRay.x264-GROUP.mkv` → **Arrival**, 2016 |
| Series | `The Bear/Season 1/The.Bear.S01E02.Hands.mkv` → **The Bear**, series 1, episode 2, "Hands" |
| | `S01E02`, `1x02` and `Season 1 Episode 2` are all read |
| Recordings | `BBC One - 2024.03.01 - Doctor Who.ts` → **Doctor Who**, BBC One, 1 March |
| Artwork | `poster.jpg`, `folder.jpg`, `cover.jpg` or a `.jpg` beside the file |

Samples, trailers, `Extras/` and `Featurettes/` folders and anything that is
not a video file are skipped. Scanning twice changes nothing: a row is matched
on its folder and its path within it, so a rescan updates what is there rather
than adding a second copy of it.

**A file it cannot read confidently is listed, not guessed at.** A video in a
TV folder with nothing in its name or its path saying which episode it is goes
to `unmatched_media` and appears under *Unmatched files* in Settings, because
an episode filed in the wrong series is worse than a visible gap. A film with
no year keeps its filename as its title rather than having one invented.

**A file that disappears is waited for, not deleted.** A share that blinks, a
drive not yet mounted or a file halfway through being copied would otherwise
take the catalogue with them. A row that a scan cannot see is stamped
`missing_since` and kept — favourites and history with it — and dropped only
once it has been missing for the grace period (`TELLY_MISSING_GRACE`, seven
days). While it is missing it is not offered to a client, because it cannot be
played; the moment a scan sees the file again the stamp clears and it is back,
the same row. A folder that is wholly absent marks nothing at all: a scan that
can see no files is not evidence that the files are gone.

### A scan publishes to the catalogue

This is the step whose absence made the whole library invisible. The scanner
writes `movies`, `series` and `episodes`; Movies and Series read the
**catalogue**; and nothing joined the two, so pressing Scan filled the first
and left the second empty.

Every scan now ends by publishing — through the `local` adapter's ordinary
import, no special path — so a file on disk reaches the catalogue by exactly
the road a provider's title does, and deduplicates against it. It never throws:
a scan that found the files has done its job, and a catalogue that could not be
updated is a line in the log, not a failed scan.

It happens on all four routes that scan: the button, `POST
/media-roots/:id/scan`, `bin/telly-admin.js scan`, and the background pass.

### Scanning as a job

    POST /api/v1/admin/library/scan/movies     and tv, recordings, or all
    GET  /api/v1/admin/library/scan            how far along, or the last one

A scan runs a few files at a time, handing the event loop back in between, so
the server keeps answering while it goes and `GET .../library/scan` reports
`processed` of `total` as it climbs — rather than sitting mute and producing
the figure only once it is already finished. One scan runs at a time; a second
request joins the one already going. When it ends the job holds what the
library now contains: films, series, episodes, recordings, and how many files
could not be read.

**No path ever reaches a client.** The API answers with an id and a playback
address — `/api/v1/stream/media/movie/12` — and a poster is
`/api/v1/art/movie/12`. A phone can play a film on this PC without being able
to name a single folder on it.

## Playing a file

Two steps, the same as a channel: the app holds the token and asks for a
ticket, the player holds the ticket and cannot carry a header.

The ticket says what will happen, so a player can prepare rather than guess:

    direct      the client can open this container. The file is served with
                byte ranges, so seeking works and the server only reads disk.
    remux       the streams are fine, the container is not — an .mkv in a
                browser. FFmpeg copies both into fragmented MP4 without
                re-encoding: a few percent of one core.
    unsupported no FFmpeg configured and the container will not play. Said
                plainly rather than appearing as a player that never starts.

`?capability=native` says the client is a real media player rather than a
browser, and the answer widens accordingly: an Android app gets `.mkv`, `.avi`
and `.ts` **direct**, so nothing is remuxed for it at all.

Transcoding — actually re-encoding the video — happens only when a request
asks for it. The default is always the cheapest thing that works, because this
PC is also serving the house's television.

FFmpeg is optional. Without it everything a client can open still plays
directly from disk; set `TELLY_FFMPEG_ENABLED=false` to say so explicitly, or
`TELLY_FFMPEG=/path/to/ffmpeg` if it is not on the PATH.

## The programme guide

    node bin/telly-admin.js add-epg "UK guide" https://example.org/epg.xml
    node bin/telly-admin.js sync-epg 1

The server downloads the XMLTV (plain or `.gz`), parses it, and stores the
programmes against the `tvg-id` they name. A channel is matched to a programme
by that id and nothing else, which is why the guide screen shows **how many of
your channels it actually matched** rather than claiming to be loaded.

A guide that will not download leaves the last one in place and records the
error. Nothing invents a programme it does not have.

## Refreshing, and what happens when a source is down

Each playlist and each guide has its own refresh interval. Every five minutes
the server looks for anything due and fetches it.

**A failure never empties a catalogue.** Channels are reconciled only after a
successful download, so a playlist whose server is having a bad afternoon keeps
the channels it had; the error is recorded against the source and shown in
`list`. Failures back off — fifteen minutes, then half an hour, and so on to a
ceiling — so a dead address is not fetched three hundred times a day.

Turning a source off hides it from every client at once and keeps its channels,
so turning it back on is instant rather than another download.

    TELLY_REFRESH_INTERVAL=0     refresh by hand only
    TELLY_SCAN_INTERVAL=0        scan media folders by hand only
    POST /api/v1/admin/refresh   one pass right now

## Serving the app

The catalogue is SQLite on this machine, so a client has to be able to reach
this machine. Opening the app from a static host over https and pointing it at
`http://192.168.1.50:8080` does not work and cannot be made to from this side:
the browser refuses it as mixed content before it is sent.

So the server offers the app at its own address, and browser and API share an
origin:

    http://192.168.1.50:8080/           the app
    http://192.168.1.50:8080/telly/     the same thing, the documented path
    http://192.168.1.50:8080/api/…      the API it talks to

Only a named list of files is served, from one directory, resolved and bounded
— the same rule the media folders follow. No directory listing, and no way to
ask for anything else.

    TELLY_SERVE_APP=false        turn it off
    TELLY_APP_DIR=/path/to/app   where index.html is (default: the directory
                                 above this one)

### Two sets of API paths

    /api/movies           the catalogue — what Movies shows
    /api/v1/movies        the raw scan of this server's own disk

They hold the same films once a scan has published, which it does on its own.
The catalogue is the one to read: deduplicated, and it carries every provider
that has a title. `/api/v1/...` is unchanged.

`/api/health` is open and needs no account, so a client can ask whether the
server is there before signing in. It reports what the catalogue holds, which
is how Settings distinguishes "no library" from "no server".

## The unified catalogue

Three libraries sit side by side: IPTV channels from playlists, the files in
this server's media folders, and — above both — **one catalogue** assembled
from several providers.

The problem it solves: the same film is on several services. Without this,
*Inception* appears four times in Movies, once per provider. So a work is
recorded once, canonically, and the providers that carry it hang off it as
**sources**:

    catalogue_movies ──< catalogue_movie_sources >── providers

**Provider identity is deliberately not part of a work's identity.** A work is
a work; a source is one provider's copy of it. That is what makes
`?provider=tubi` a filter that narrows the list rather than a different list,
and it is why the screen shows one *Inception* with three ways to play it.

The local media folders are a provider of this catalogue like any other — see
[PROVIDERS.md](../PROVIDERS.md) — so an existing installation keeps everything
it had and gains a catalogue on top. Nothing about `movies`, `series` and
`episodes` changed.

### Which provider, and what it permits

Read [PROVIDERS.md](../PROVIDERS.md). The short version: of the five
commercial services, **none publishes a catalogue interface a third party may
read**, so none has an importer and none can be switched on. The Internet
Archive does, and works. Each provider's assessment is a row in `providers`
with a date and a reason, surfaced in Settings, so the answer is checkable
rather than buried.

### Deciding whether two records are the same work

In `services/dedupe.js`. Three outcomes, not two:

    MERGE     confident — attached to the work that exists
    REVIEW    suspicious but not confident — parked for a person, both stay visible
    DISTINCT  no reason to think they are the same

Merging two different films is worse than showing two cards: two cards are
visibly wrong and somebody fixes them, whereas a bad merge quietly hides a film
and attaches the wrong provider to it. So the ladder is cautious:

| | | |
|---|---|---|
| 0 | this provider's own id, already filed | decisive |
| 1 | a reliable external id (IMDb and friends) | decisive |
| 2 | normalized title + year | merge |
| 3 | original title + year | merge |
| 4 | title, year within one, **and** a runtime within 3 min or a shared director | merge |
| 4 | title, year within one, nothing else to compare | **review** |
| 5 | title matches, one side has no year | **review**, never merged |

Rung 0 matters more than it looks. Without it a work the provider gives no year
for can never match itself — rung 2 needs a year, and rungs 4 and 5 only ever
queue — so every refresh would file another copy and the catalogue would grow a
duplicate a week.

Normalizing folds what is noise and keeps what is not: articles, punctuation,
diacritics and `&`/`and` go; roman numerals become digits so *Rocky II* lands
where *Rocky 2* does; and **a trailing year that equals the record's own year
comes off**, because `Arrival.2016.1080p.mkv` reads as "Arrival 2016" and is the
same film as a provider's "Arrival". A trailing number that is *not* the year
stays, so *Blade Runner 2049* is never *Blade Runner*.

Series deduplicate the same way. An **episode** is identified by
`(series_id, season_number, episode_number)` and nothing else, so the same
episode on four providers is one row with four sources.

### Episodes, seasons and a work's metadata

Everything a provider makes available is kept: title, original title, year,
release date, description, runtime, genres, rating, age rating, language,
country, poster, backdrop, thumbnail, cast with characters and images,
directors, writers, keywords and external ids. Genres, countries, languages and
keywords share one `catalogue_tags` table, so the four filters are one index
and a provider that invents a fifth kind of tag needs no migration.

### Playing a work

`metadata_url` and `playback_url` are separate columns, because they are
separate things. A source's `playback_type` is one of:

    direct    a progressive file the player opens
    hls       an HLS manifest
    dash
    web_only  the provider plays this in its own app or site, and only that
    none

`POST /stream/catalogue/:kind/:id/ticket` answers with one of three shapes:

    { mode: 'local',  url: '/api/v1/stream/media/movie/12?ticket=…' }
    { mode: 'direct', url: 'https://provider.example/video/123/master.m3u8' }
    409 WEB_ONLY     { provider, webUrl, alternatives: [ … ] }

A local source carries the row id of the file, not a URL, so the existing path
guard, ticket and remux decision are unchanged. A remote source hands over the
address **the provider published for this purpose, unchanged** — nothing is
derived from a web page and nothing is unwrapped. And `web_only` is reported
rather than worked around: the catalogue stays honest about who carries the
title, and says plainly that Telly cannot open it.

Preference order, which is also what "automatically select the preferred
working source" means: something playable before something web-only, this
server's own disk before anything that needs the internet, and an available
source before one last seen failing.

### Importing, politely

Every outbound request an adapter makes goes through `ctx.get`, so the
provider's own delay, timeout, retries and request count are enforced in one
place rather than trusted to each adapter — an adapter cannot reach `fetch`
directly, and so cannot accidentally be impolite.

- **A delay between requests**, per provider.
- **429 or 503 with `Retry-After` is obeyed as given**, not retried through.
- **401 or 403 is taken as an answer** and not retried another way. If a
  provider refuses an identified client, that is its answer.
- **Timeouts abort**, so a provider that stops answering is a failure rather
  than a hang.
- **Failures back off** — fifteen minutes, then half an hour, to a ceiling of a
  day — so a service having a bad afternoon is not asked three hundred times.
- **One import per provider at a time.** Two people pressing Refresh make one
  pass.
- **One bad record does not end an import of four thousand.** It is counted and
  the next one is read.

Artwork is fetched once, and once means once: a poster already on disk is not
re-requested by the next import, or the one after it. The row remembers the URL,
where the copy went and the validators it was served with. Clients are given a
Telly address where a copy exists, so the provider is not asked for the same
poster by every device in the house. A provider whose terms do not permit a
local copy is recorded `reference_only` and simply linked.

A copy that is no longer on disk — pruned, or a restored data directory — is
fetched whole rather than revalidated. `If-None-Match` would invite a 304,
and a 304 means "keep what you have", which is not an answer when there is
nothing to keep.

### PeerTube

A catalogue provider like any other, with one difference that drives its whole
design: PeerTube is a federation, so "the provider" is not one service with one
set of rules but any number of independent servers.

    sources   kind = 'peertube', one row per instance, with a `settings` JSON
              column carrying that instance's own filters
    adapter   src/services/providers/peertube.js — walks the enabled instances
    policy    src/services/peertube.js — licence, admissibility, playback
              choice. Touches neither the network nor the database, which is
              what makes the policy exhaustively testable.

**Two gates, and both are checked on every import.** The instance has to be on
`config.peertube.allowedHosts`, and the video's licence has to be one of CC0,
CC BY or CC BY-SA. The allowlist is re-checked at import time rather than
trusted from when the source was created, because an operator may tighten it
and a source added under the old list must stop being read.

**`admissible(video, opts)` is the whole policy**, in one function, in this
order: allowed instance → not live → not NSFW (and a video that never said is
treated as unsafe) → long enough → not longer than the ceiling → not titled as
a trailer or clip → licence known → licence permitted → licence permitted for
*this source* → something public to play. It returns the reason it refused,
and the reason is one of the counters the import log carries.

**Playback is remote and direct.** A public HLS manifest where the instance has
one, a public progressive file where it does not, played by the client from the
instance. The source is not `credentialed`, so `publicSource()` hands the client
the address rather than a path on this server — nothing is proxied and nothing
is downloaded. An address carrying a token, an expiry or a signature is treated
as no playable media at all: storing one would give the catalogue an entry that
dies in an hour, so the identity (`external_uuid`, `source_instance`) is kept
and the address re-derived on the next sync.

**Deduplication** is the existing ladder, unchanged. `provider_content_id` is
`<instance>:<uuid>` — including the port, because two instances on one machine
are two libraries — so rung 0 handles the same video from the same instance,
and two different films with similar titles cannot collide on it.

**Provenance travels with the copy, not the work**, because the same film could
come from one instance under CC BY and another under a licence Telly refuses:
`licence`, `licence_url`, `attribution`, `author`, `source_instance`,
`source_url`, `external_uuid` and `last_seen_at` are columns on
`catalogue_movie_sources`. The licence and the attribution reach the client and
are shown on the title's screen — under CC BY that is a condition of use.

**TMDB may improve a record and can never license one.** `admissible()` has no
way to be told about TMDB at all; the licence decision is made from the
PeerTube record alone, before any artwork pass runs.

    TELLY_PEERTUBE_HOSTS        the allowlist; replaces the shipped one
    TELLY_PEERTUBE_MIN_SECONDS  2700 — feature length
    TELLY_PEERTUBE_MAX_SECONDS  21600
    TELLY_PEERTUBE_PAGE         50 results a request
    TELLY_PEERTUBE_PAGES        4 pages a search
    TELLY_PEERTUBE_REQUIRE_HLS  false
    TELLY_PEERTUBE_WEB_VIDEO    true

### Getting a poster onto every card

A catalogue is a wall of pictures, and an Xtream panel's poster field is empty
or broken often enough that a real subscription arrives with holes in it. So
there is a ladder, run as a pass over rows that already exist — it imports
nothing, it touches no source, and it never downloads a video.

1. **The provider's own.** If a provider published a poster and it is a real
   picture, that is the answer. It is the artwork for the copy the household
   can actually play, and no outside service is asked. A poster already in the
   cache is not even re-fetched, which is what makes a second pass over a
   settled catalogue nearly free.
2. **TMDB by id.** A provider that supplies a TMDB id has said exactly which
   film this is — one request, no judgement, nothing to get wrong. Xtream
   panels supply these, so on a real subscription this is the common case.
   Ids come out of the catalogue's own `catalogue_ids` table, the same one the
   deduplicator reads, and an id found this way is written back to it.
3. **TMDB by title and year, rationed.** Only where it is safe to guess: a
   year is required, the candidate's year must match or be one out, and the
   name must score at least `TELLY_TMDB_MIN_SCORE` on the same comparison form
   the deduplicator uses. A wrong poster is worse than no poster. A pass
   spends at most `TELLY_TMDB_LOOKUPS` searches in total — twenty-four
   thousand films do not become twenty-four thousand searches.
4. **Nothing**, which is a perfectly good answer. The web app draws its own
   generated artwork from the title, and anything that would rather have an
   image URL can use `/catalogue/art/placeholder/:kind`.

TMDB is the only external metadata source, it is off unless you set a key, and
it is their documented public API. Nothing here scrapes a web page and nothing
here reads IMDb: an IMDb id is stored when a provider or TMDB supplies one, but
it is never followed, because IMDb publishes no interface for this.

TMDB is a fallback, not an authority. It fills only empty columns — a provider
that gave a plot keeps its plot — and it never overrules a provider's poster.

Each work records what was tried, so the next pass does not try it again from
scratch:

| `art_state` | what it means | when it is looked at again |
|---|---|---|
| *(blank)* | nobody has looked yet | next pass |
| `provider` | the provider's own poster, cached | only if it falls out of the cache |
| `tmdb` | TMDB supplied one, cached | only if it falls out of the cache |
| `none` | looked, found nothing | after thirty days |
| `nokey` | nowhere to look — TMDB was off | next pass, so setting a key takes effect at once |

Run one by hand, or let the refresh scheduler do it:

    node bin/telly-admin.js artwork [limit]

    TMDB is configured (w342 posters, 250 searches a pass).
    Looked at 9: 1 from the provider, 4 from TMDB, 4 with nothing to find.
    TMDB: 2 by id, 5 by title and year, 245 search(es) left in this pass's ration.
    Cache: 5 picture(s), 0.0 MB of 2048.0 MB, 3 that would not load.
    Films : 4 of 8 have a poster (1 provider, 3 TMDB), 4 without, 0 not looked at yet.

### What a client is handed

Never somebody else's image URL. A work's `poster` is an address on this
server, signed:

    /api/v1/catalogue/art/417/hT9mKq2bXnR4vD8sLw0ZaQ

The signature is an HMAC over the id with the server's secret, which is what
lets this one route sit outside the authenticated plugin — a browser cannot put
an `Authorization` header on an `<img>`, and the alternative, bare sequential
ids, would let anyone walk the cache. It is `immutable` for a year, because the
id changes when the picture does. A work with no artwork has an empty `poster`
and a `posterFallback` pointing at the placeholder, so a client chooses between
drawing its own and asking for a plain one rather than showing a broken image.

### Keeping it to a sensible size

A poster is small; twenty-four thousand of them are not. Posters are fetched at
a card's size rather than at print resolution — about forty kilobytes a film,
so a twenty-four-thousand-title catalogue settles near a gigabyte — and two
ceilings keep it there:

| | | |
|---|---|---|
| `TELLY_ART_MAX_BYTES` | 768 KB | anything bigger is refused, not stored |
| `TELLY_ART_MAX_MB` | 2048 | the size of the cache. A real ceiling: see below |
| `TELLY_ART_BATCH` | 200 | how many works one pass looks at |
| `TELLY_ART_RETRY_DAYS` | 7 | a picture that would not load is tried again after this, so one bad afternoon on somebody's image host does not blank a poster for good |

#### `TELLY_ART_MAX_MB` is a ceiling, not a suggestion

A new picture is written only once there is room for it, and room is **made**
rather than waited for: the least recently used pictures are evicted until the
cache will hold the one that has arrived. Nothing is refused for want of space
— the only thing eviction cannot help with is a single image larger than the
whole cache, and the per-image limit rules that out long before.

The ceiling is checked against the picture's **real size**, after the body has
been read, so the picture that crosses the line cannot sneak in. And it is
checked against **the folder**, not only against the `size_bytes` column: the
two drift, always in the same direction — files on disk that no row claims,
left by a write whose row update did not land, a picture that came back under
a different content type, a data directory restored from a backup older than
its database. Any prune reconciles the folder against the ledger, deletes
what nothing claims, and relists any cached row whose file has gone (clearing
its validators with it, so a later fetch cannot take a `304` as permission to
keep a file that is not there).

A picture evicted for space is marked `evicted` rather than dropped: the
artwork pass leaves those rows alone, because re-fetching a picture that was
just deleted for want of room would evict another to pay for it — a treadmill
against somebody else's image host for no gain. Their works keep their poster
URL and are handed the provider's address, so the card still shows a picture.
When there is room again — the limit raised, or a prune by age — those rows
go back in the queue on the next pass.

So on a catalogue larger than the cache, the steady state is: the cache holds
its ceiling's worth of the most recently used posters, and the rest are shown
from their provider. Raising the limit is how you keep more of them.

    node bin/telly-admin.js artwork-prune [keepDays]

Drops what nothing has asked for in `keepDays` (90 by default), reclaims
anything on disk the cache no longer has a record of, and then brings the
whole thing under the ceiling however recently the pictures were used. It
removes **only cached picture files** — never a catalogue record, never a
poster URL, never a source.

### Switching TMDB on

    TELLY_TMDB_KEY=…            off unless this is set
    TELLY_TMDB_POSTER=w342      the size fetched; bigger is wasted on a grid
    TELLY_TMDB_BACKDROP=w780
    TELLY_TMDB_LANG=en-GB
    TELLY_TMDB_LOOKUPS=250      title-and-year searches per pass
    TELLY_TMDB_MIN_SCORE=0.82   below this the match is thrown away
    TELLY_TMDB_DELAY=120        milliseconds between requests
    TELLY_TMDB_TIMEOUT=12000

Get a key from [themoviedb.org](https://www.themoviedb.org/settings/api). Their
terms ask for an acknowledgement wherever the data is used, which Settings
carries and which is repeated here:

> This product uses the TMDB API but is not endorsed or certified by TMDB.

### The import log

One row per run, per provider, with exactly the figures the brief asks for:
movies, series and episodes discovered; new, updated, duplicates merged, queued
for review, unmatched; errors; and requests made. A provider that may not be
imported from is recorded as `skipped` **with its reason**, so the log says
plainly why there is nothing from Tubi rather than looking like a fault.

    GET /api/v1/admin/providers/imports
    GET /api/v1/admin/providers              each provider's latest run

### Forgetting a provider

Switching a provider off stops it importing and keeps what it contributed, so
switching it back on is instant. Forgetting its titles is a separate, deliberate
act:

    DELETE /api/v1/admin/providers/:id/catalogue

Its sources go, and a work left with no sources at all goes with them — a film
nobody carries is not in the catalogue, it is a ghost. A film several providers
had simply loses one of its ways to play.

    TELLY_ARCHIVE_BASE=https://archive.org   a mirror, or a local instance

## The channels Telly sets up for you

Two playlists come with it, fetched from [iptv-org](https://iptv-org.github.io/)
rather than copied into this repository, so a channel added or dropped upstream
arrives on the next refresh:

    GET  /api/v1/admin/sources/builtin                        what is available
    POST /api/v1/admin/sources/builtin  {"enable":["iptv-org:uk"]}

| key | |
|---|---|
| `iptv-org:uk` | `https://iptv-org.github.io/iptv/countries/uk.m3u` |
| `iptv-org:us` | `https://iptv-org.github.io/iptv/countries/us.m3u` |

These are the country lists, not the global one, and they carry public
free-to-air and free ad-supported streams only. There is no subscription to put
here, and nothing in Telly accepts one for these.

`enable` is the exact set that should be on, so the Settings screen can send
what it is showing. Each is keyed on `builtin` rather than on its URL: setting
one up twice adopts the row already there, and a file iptv-org moves corrects
that row instead of adding a second source beside it — so favourites and health
history stay with the channels. Override an address with `TELLY_IPTV_ORG_UK` or
`TELLY_IPTV_ORG_US`.

## Does the channel actually play?

A public list of a thousand streams is mostly a list of a thousand addresses
that used to work. So every channel is tested, and **an HTTP 200 is not
treated as an answer** — a dead CDN returning an HTML error page is a 200.

    unchecked                 not looked at yet. Still offered: a library
                              nobody has swept is shown in full, not hidden.
    working                   media came back. Re-checked once a day.
    temporarily_unavailable   it did not answer. Kept, shown, and retried on a
                              widening interval — half an hour, then an hour…
    failed                    three checks in a row failed. Kept and marked,
                              not deleted; the retry interval keeps widening
                              to a ceiling of a day.

What a check actually does, with a short timeout (`TELLY_HEALTH_TIMEOUT`,
8 seconds) and never more than about a megabyte read:

- **ffprobe**, where it is installed: the first video stream only, with
  `-probesize` and `-analyzeduration` capped. A codec and a stream back means
  playable media.
- **otherwise, the bytes themselves.** An HLS manifest must begin `#EXTM3U`
  *and* name segments or variants — an empty playlist is not a channel. MPEG-TS
  must have the 0x47 sync byte at 188-byte intervals. MP4 must carry `ftyp`,
  `styp`, `moov` or `moof`. An HTML page, an empty body or a manifest listing
  nothing all fail.

Each channel records `health_status`, `last_checked_at`, `last_success_at`,
`last_failure_at`, `failure_reason` and `consecutive_failures`. Clients ask for
what they want:

    /api/v1/channels                   playable: working + unchecked + temporarily off
    /api/v1/channels?health=working    only what was proved to play
    /api/v1/channels?health=failed     for an operator working out why
    /api/v1/channels?health=any        everything

Sweeps run a few at a time rather than opening a thousand sockets
(`TELLY_HEALTH_CONCURRENCY`, 6; `TELLY_HEALTH_BATCH`, 120 per background pass),
and only channels whose next check is due are touched.

    POST /api/v1/admin/sources/:id/health            check that source now
    POST /api/v1/admin/sources/:id/refresh-and-check fetch it, then test it
    POST /api/v1/admin/check-stream  {"url":"…"}     one address, on its own
    GET  /api/v1/admin/health-summary                the figures, per source

    TELLY_HEALTH_ENABLED=false   stop checking altogether
    TELLY_FFPROBE=/path/to/ffprobe

## Importing a playlist twice

A refresh does not replace a source's channels; it reconciles them. Identity is
the **stream URL** within the source, because a group title is the publisher's
filing and changes between refreshes without the channel changing. So:

- a channel already there is updated in place, keeping its id — and with it
  every favourite, every hidden flag and its whole health history;
- a channel that is new is added;
- a channel that has gone from the playlist is marked `active = 0`, **not
  deleted**, so it stops appearing but comes straight back, with its history,
  if the publisher puts it back next week.

The source records what the last import did: `lastImport.added`,
`.updated`, `.removed`.

## M3U, in and out

M3U is the interchange format; SQLite is the catalogue. A playlist comes in
through a source and goes back out through the export, which builds one file
from whatever is in the database — several sources, de-duplicated, with the
`tvg-id`, `tvg-logo`, `tvg-country` and `tvg-language` each channel carries.

    node bin/telly-admin.js export     > everything.m3u
    node bin/telly-admin.js export 1   > just-that-source.m3u

It carries real stream addresses, which is why it is an administrator action
and not something a client may fetch.
