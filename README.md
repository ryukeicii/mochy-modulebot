# Mochy module feed

A Cloudflare Worker behind Mochy's **Module Browser**. It reads the module forums in Mochy's Bar with a bot every 10 minutes,
opens each post's zip for its manifest and icon, and keeps one list. The app signs people in with Discord through the worker,
and only people in the server can see the list or download a zip. A paid forum shows its modules to everyone in the server, but
locked: only people who can see that forum in Discord can download from it.

The app never holds a Discord token. It gets a random session id; the worker keeps the person's tokens, asks Discord again
every 10 minutes whether they're still in the server and which roles they have, and passes zips through so Discord's file
links (which run out after a day) are always fresh.

Free modules' zips are also copied into the R2 bucket (a few each cron run, the most added first) under
`zips/<post>/<random>/<file>`, and the list hands that `cdn.mochy.fun` address to the app as `zip`, so a download never
touches the worker. Only the signed list gives the address out, and an `/update` or `/unpublish` deletes the old copy on the
next run. Paid modules are never copied and stay behind the worker's lock. The app tells the worker about zips it fetched
this way in an `X-Mochy-Added` header on its next visit to the list, so they still count for Popular. Older apps that ask
`/modules/<post>/zip` get the R2 copy too, without the worker asking Discord.

`ZIP_COPY_LIMIT_GB` (6 by default, R2's free storage is 10) caps the whole bucket, pictures included: once a copy would
push it past that, copying stops and the bot posts "Zip storage is full" in the log channel once. Copies already there
keep working, and new or updated zips go through the worker until there's room again. `"0"` turns the copies off: the
list hands out no cdn links, `/zip` goes back to Discord, and the files already in the bucket can be deleted by hand.

## Posting a module

One forum post per module, and **a post only shows in the store once its maker publishes it** with `/publish`, `/publishlink`
or `/publishweb`.

- **Title:** the module's name in the store. A `[LOOKS]` or `[PLAYERTHEME]` prefix is fine; it's taken off. Renaming the post
  renames the module within 10 minutes.
- **Tags:** the forum's tags say what kind it is. A tag with "player" in it makes a player theme; "look", "theme", "skin",
  "glass" or "font" a look; "source", "audio", "lyrics", "metadata" or "provider" a source. "Paid" or "premium" marks it
  paid. With no tags, the title's prefix or the manifest decides.
- **Attach the `.zip` or `.mochypck`** (the same one Mochy adds from a file) and a picture of it in the same message (or across two messages).

Every command points at a message: paste its link (copy it from the message's menu), or just its id when you run it inside
the post. The post's author and mods can use them. When one works the bot posts what changed in the post for everyone; when
something's wrong, only you see why. A publish posts a card with the banner, icon, version and type, and a short "Changing it
later" list (how to bring out a new version for that kind of module, `/description`, the picture commands, renaming the post,
`/unpublish`); `/update` posts a smaller card with the old version next to the new one. Their pictures come from `ASSETS_URL`.

| Command | What it does |
|---|---|
| `/publish` | Puts the post in the store. The message needs the `.zip` or `.mochypck` and at least one picture (or pass a second `module` message): the first picture becomes the banner and the message's words the description. The author gets the publisher role. |
| `/publishlink` | For a module people add by link (a GitHub project or a module's address): the message needs the link and a picture (or a second message). The store's ADD adds it from that link, so its updates come from there too. |
| `/publishweb` | For a module that lives on a web page: the message needs the page's link and a picture (or a second message), and the store's button opens it. |
| `/modulepack` | For several modules in one post: the message needs at least two `.zip`/`.mochypck` files or links (or both, up to 10) and a picture. Each file is read for its name, version and icon; a link takes its name from `[Name](link)` or the GitHub project. People add each one on its own from the pack's page. Run it again to change what's in the pack. |
| `/update` | Makes that message's `.zip` or `.mochypck` the module now. A picture next to it becomes the new banner. Without it, the newest upload from the author takes over within 10 minutes; a picked upload stays until the author posts a newer one. |
| `/preview` | The message's pictures (up to 8) become the store page's previews. |
| `/banner` | The message's first picture becomes the store page's banner. |
| `/icon` | The message's first picture becomes the store icon, in place of the zip's own. |
| `/description` | Changes the words on the store page. Without `text` it opens a box with the current description to edit; with `text` it sets it straight away (`\n` for a new line). Empty, or `clear`, goes back to the module's own description. Takes an optional `post` link or id, like `/unpublish`. |
| `/setchart` | `lvl` 1 to 5 and a published post (its link or id, or `clear`): puts that module at that spot in the store's "Top picks". Only members with a role in `CHART_ROLES`, the server's owner and its admins can use it. |
| `/chart` | Mods, devs and admins only: `add` or `remove` a published post on Top picks, Must have, Hi-Res or Minigames (removing overrides a matching Discord flair); `review` every chart and top Popular download counts; `sync` immediately with Discord's current forum flairs. |
| `/autoreply` | `add` a trigger, what the bot says back and a type: *exact* answers only a message that's just the trigger ("want"), *anywhere* answers it inside any message ("i want this"). Fill in `reply2` to `reply10` too and each answer picks one at random. Adding the same trigger again changes it. `remove` one (it suggests triggers as you type) or `list` them all. Triggers match whole words, any case; each one answers a channel at most once every 3 seconds, and bots never get an answer. Only members with a role in `CHART_ROLES` (the mods and devs), the server's owner and its admins can use it. |
| `/ban` | `user`, `duration` (`30m`, `2h`, `3d`, `1w` or `forever`), `reason` and an optional `deletemessage`. DMs them first (one of a few random "Oooopsieee, you got banned..." lines, since a banned person can't be DMed), then bans. A timed ban is lifted by the cron, so up to 10 minutes late. Works on someone who already left too (paste their id). |
| `/revokeban` | Lifts a ban early: its `user` box is a dropdown of everyone banned that narrows as you type (or paste an id). Optional reason for the log. |
| `/mute` | `user`, `duration` up to 28 days and `reason`: a Discord timeout, which Discord lifts by itself, and a random DM. |
| `/revokemute` | Lifts a mute early. |
| `/warn` | `user` and `reason`. The first warning mutes for 30 minutes, the second bans for 3 days, the third and every one after bans for good; the DM says which warning it is and what happens, and a warning that bans is said in the channel like `/ban`. Warnings never run out. |
| `/warnings`, `/revokewarn` | List someone's warnings, or take one back, picked from a dropdown of their warnings (the latest when left empty). A mute or ban it brought stays. |
| `/lock`, `/unlock` | Only staff can talk in a text, announcement or forum channel (this one, or the one picked), until `/unlock` or an optional `duration` runs out. The old permissions come back exactly as they were. |
| `/embed` | Posts a card as the bot in this channel, or the `channel` picked: a `title`, `text` (`\n` for a new line), a hex `color` (green when empty) and an `image` sent with the command. The picture is uploaded with the bot's message, so it doesn't vanish when the command's own upload link runs out. With no title or text it opens a box to write them in, and the picture waits 15 minutes for it. Slash only. |
| `/whatis` | Answers everyone with a link to the module guide. |
| `/src` | Answers everyone with a link to this repo. |
| `/web` | Answers everyone with mochy.fun, where Mochy is for PC (Linux, Windows, macOS) and Android. |
| `/help` | Lists every command and what it does, only for whoever asked. |

The mod commands (`/ban` down to `/embed`) are for members with a role in `CHART_ROLES` or `MOD_ROLES` (the junior mods), the server's owner and its admins.
Junior mods can't `/ban` or `/revokeban`; they only ban through `/warn`'s steps. Short names run the same commands: `/b` (ban), `/m` (mute), `/w` (warn), `/ub` `/uban` `/unban` (revokeban), `/um` `/umute` `/unmute` (revokemute) and `/uw` `/uwarn` `/unwarn` (revokewarn); they live in each command's `aliases` in `src/catalog.ts`. When one works, the bot posts a card saying what happened
in the channel for everyone ("**X** was banned by moderator **Y** because Z"); when something's wrong, or there's something
only the mod should know (their DMs were closed), only the mod sees it. `/warnings` stays private. Nobody can use them on the
owner or an admin, and mods can't use them on other staff or on anyone whose top role is as high as theirs. Each one also posts
a card with who, who did it and the DM's fate in the channel `BAN_LOG_CHANNEL` points at; without it the bot finds one called `#mochy-ban-log`, or makes it
(visible only to staff).

Every command's name, its short line in Discord and its line in `/help` live in `src/catalog.ts`, which `npm run register`
reads too, so a new command goes there first.

For the link ones the message's words, without the link, become the description, and its author shows as the maker.
`/update` only swaps zips; run the link command again to change a link, or `/publish` to switch to a zip.

Pictures are copied into the worker (up to 8 MB each), since Discord's own picture links run out after a day. If a command
answers that it can't see what's in messages, Message Content Intent is off in the Developer Portal.

## Setting it up

1. **The Discord application.** In the [Developer Portal](https://discord.com/developers/applications), make a new
   application (not the one Mochy's Rich Presence uses).
   - **Bot:** add a bot, copy its token, and turn on **Message Content Intent** (without it Discord hides a post's
     attachments from the bot).
   - **General Information:** copy the *Public Key* into `PUBLIC_KEY` in `wrangler.toml` (slash commands are signed with it).
   - **OAuth2:** copy the client id and client secret, and add the redirect `https://<your worker>/callback`.
   - **Invite the bot** to Mochy's Bar with the `bot` and `applications.commands` scopes and *View Channels*, *Read Message
     History*, *Send Messages in Threads* and *Manage Roles*, and make sure it can see every module forum, the paid ones included. Drag the bot's role
     above the publisher role (`PUBLISHER_ROLE`), or it can't hand that one out. *Send Messages in Threads* lets the bot reply with one-click Publish/Update buttons when a maker posts a new module or uploads a new `.zip`/`.mochypck`. Auto replies also need *Send Messages* in every channel they should answer in. The mod commands need *Ban Members*, *Timeout Members* and *Manage Channels* (to make `#mochy-ban-log`), with the bot's role above everyone it should act on.
2. **The worker.**
   ```
   npm install
   npx wrangler d1 create mochy-module-feed                       # put the database_id it prints into wrangler.toml
   npx wrangler d1 execute mochy-module-feed --remote --file=schema.sql
   npx wrangler r2 bucket create mochy-module-feed-assets         # connect cdn.mochy.fun as its custom domain in Cloudflare R2
   npx wrangler secret put BOT_TOKEN
   npx wrangler secret put CLIENT_SECRET
   npx wrangler secret put STORE_KEY        # the same key as MODULE_STORE_KEY in Mochy's local.properties and GitHub secrets
   ```
   In `wrangler.toml` set `CLIENT_ID`, `ASSETS_URL` (your R2 bucket's public custom domain so icon and picture loads skip the worker), and list every module forum in `FORUMS`, for example
   `[{"id": "1566642801482006599", "paid": false}, {"id": "<paid forum id>", "paid": true}]`. Then `npx wrangler deploy`.
   Any existing icons or pictures still in D1 are copied to R2 automatically on the cron, and `/modules` switches to `ASSETS_URL` as soon as the copy finishes.
   The first list is read on the first cron run or the first time someone opens the browser.
3. **The commands.** Once it's deployed, run `BOT_TOKEN=<bot token> npm run register -- https://<your worker>`. It checks
   `CLIENT_ID` and `PUBLIC_KEY` against the bot, adds the commands to Mochy's Bar and sets the app's Interactions Endpoint URL
   to `https://<your worker>/interactions`.
4. **Mochy.** Put the worker's address in `ModuleFeed.FeedUrl` (`modules/browser/ModuleFeed.kt`) and build.

## Official builds only

The store only answers official Mochy builds. They carry `MODULE_STORE_KEY`, which lives in Mochy's `local.properties` and
its GitHub Actions secrets but never in its public code, and sign each request with it: an HMAC-SHA256 over the time, the
method, the path and the session (`X-Mochy-Time`, `X-Mochy-Sign`), or over the state in the sign-in link (`t`, `sig`). The
worker checks it against `STORE_KEY` and turns anything else away with `403 unofficial_build`, which the app shows as its
"you're using a fork" page. A signature more than five minutes off is turned away too, so a copied request soon stops
working. Pictures, icons, signing out and Discord's own calls need no signature.

This stops forks built from the source. The key is inside every official APK, scrambled but there, so someone who digs it
out could still get in; changing the key (all three places) and shipping a new build shuts them out again.

## Staying online

Discord only shows a bot online while it holds a gateway connection, and a worker can't keep one open. `Presence`
(`src/presence.ts`) is a Durable Object that does: its alarm sends the heartbeat every ~41 s, a dropped connection resumes
the same session instead of signing in again (Discord allows 1000 sign-ins a day), and the cron wakes it every 10 minutes in
case it ever stopped. A rejected token waits for the cron rather than retrying. Kept awake all day it uses about 83% of the
free plan's daily Durable Object time; going over only takes the green dot away until the next day.

## The api the app uses

Every call but `/login`, `/callback`, `/icons/<post>`, `/pictures/...` and `/interactions` (Discord's, signed with the public key) takes
`Authorization: Bearer <session>` and the build's signature (see Official builds only); `/login` carries its signature in the link.

| Call | What it does |
|---|---|
| `GET /login?state=<app state>` | Off to Discord to sign in; comes back to `mochy-modules://signed-in?session=…&state=…` (or `error=…`) |
| `GET /me` | `name`, `avatar`, `member`, `invite` |
| `GET /modules` | `me` (as `/me`) and the published modules: `id` (the post), `name`, `moduleId`, `version`, `author`, `description`, `kind` (`look`, `player`, `source`, `other`), `category`, `subcategory`, `tags` (Discord forum flairs), `flairs` (Discord flairs merged with manifest flairs), `downloads` (deduplicated download count), `paid`, `locked`, `icon`, `banner`, `previews`, `postUrl`, `size` (a pack's zips together), `updated`, `install` (`zip`, `link`, `web` or `pack`), `link` and `pack`; `chart` (Top picks post ids in order); `collections` (`must_have`, `hi_res`, `minigame` post ids synced from mod picks and Discord flairs); `popular` (post ids sorted by download count); and `categories` (every forum flair in order). `403 not_member` with the invite when they're not in the server, `503 warming_up` before the first read |
| `GET /modules/<post>/zip` | The module's zip, or with `?item=<id>` one of a pack's, also recording one deduplicated download in a coalesced batch; `403 locked` for a paid one they can't see, `404 not_a_zip` for a linked one or a pack without `item` |
| `POST /modules/<post>/download` | Records one deduplicated, rate-limited download for link/web modules in the same coalesced batch |
| `GET /icons/<post>` | The icon from the zip |
| `GET /pictures/<post>/<id>` | A banner, preview or `/icon` picture, cached for good since a new picture gets a new id |
| `POST /signout` | Forgets the session |

## Tests

`npm test` (Node 23 or newer, which runs TypeScript as is). They read a small stand-in module zip, check the permission maths, and run
the whole worker against a pretend Discord: signing in, the cron, the list, the paid lock, the downloads, the store commands, `/autoreply`, the mod commands, `/whatis`, `/src` and `/help`; and the online connection, auto replies included, against a pretend gateway.
