# The tryout protocol

A walk through a running copy, for a human or an agent, with the expected
outcome beside each step. It exists for what the automated suite cannot see:
real browser layout at phone widths, a real calendar client, and the wiring
between features end to end. The fine-grained invariants live in the tests —
`pnpm check` and `pnpm test` are the gate, and a claim that can be a test
belongs there, not here.

The feature list this protocol exercises is [features.md](./features.md); when a
feature's observable behaviour changes, the check that exercises it changes in
the same PR.

For checking a **single merged PR** rather than walking the whole app,
[`../tryouts/AGENTS.md`](../tryouts/AGENTS.md) is the rig an agent boots and the method it
follows.

**Run it against a disposable copy, never a live installation** — the protocol
creates accounts, burns and content.

**A glyph for a control in these docs stands for the drawn icon of that meaning**, not for an
emoji on screen: since #621 every control is Lucide line art, so ✏️ means the pen, 🗑️ the bin, ☰
the menu, ✕ the close, ⚙️ the cog, ↻ the reload, 🖼 the picture button and 🙋 the raised hand.
What the pages, a card's entry marks and the Leads phases wear really is emoji, and so are the
two states — 🔔 / 🔕 and ♡ / ❤️‍🔥 — for the reason `docs/the-app.md` gives under **The icons**.

[← back to the README](../README.md)

## Setting up

1. `pnpm install`, then `pnpm dev:backend` and `pnpm dev:web` in two terminals;
   open `http://localhost:5173`. (Sessions over plain HTTP work on `localhost`
   only — any other origin silently drops the cookie.)
2. Create the first admin:
   `ADMIN_EMAIL=admin@example.org ADMIN_PASSWORD=... pnpm --filter sage-burner-backend admin:create`
   — it grants `admin` and `member` both.
3. Hold four personas across browser profiles or private windows: a signed-out
   visitor, an applicant, an approved member, and the admin. The applicant and
   member come out of the protocol's own first steps.

**Four checks need the built web app instead, served by the backend on port 3000.**
The dev pair above cannot pass them — not because anything is broken, but because
that setup does not serve the pieces they exercise. `docs/configuration.md` has the
recipe:

```sh
pnpm --filter sage-burner-web build
SESSION_SECRET=$(openssl rand -base64 48) WEB_ROOT=$PWD/apps/web/dist pnpm dev:backend
```

A fresh `SESSION_SECRET` invalidates the sessions from the `dev:web` phase — cookies
are not port-scoped — so all four personas sign in again on `:3000`.

- **The share card** (_First contact_): the shell handler that injects the `<meta>`
  tags registers only when `web_root` is set, so the dev backend answers `/` with a
  404 and Vite serves `index.html` uninjected.
- **Subscribing to push** (_Being told_) and **offline from cache** (_Installing,
  offline_): `/sw.js` exists only after `vite build --config vite.sw.config.ts`,
  which `pnpm dev:web` never runs — there is no service worker there at all.
- **Offers to install / the home-screen tile** (_Installing, offline_):
  `/manifest.webmanifest` is a backend route at a path outside `/api`, and the Vite
  proxy forwards `/api` only, so it is never reached from port 5173.

Where a step says "phone width", use a viewport under 45rem (~720px); "narrow
phone" means 360px.

## First contact, signed out

- [ ] The homepage names the installation in the bar and shows the active burn —
      name, dates, place, rendered welcome text — or, with no coming burn, no
      stale past one.
- [ ] The only nav is Apply and Log in; no bottom bar appears at phone width.
- [ ] Burn-scoped API reads refuse a signed-out caller; the SPA's guarded pages
      are not reachable.
- [ ] `curl -s http://localhost:3000/ | grep og:` — the shell carries the
      installation's own title and description, not the software's.

## Applying, and being let in

- [ ] `/apply` as the visitor: creating an account (email + password) leads into
      the questions; the form renders whatever questions the admin has set, in
      order, and refuses submission with a required question blank or an
      agreement unticked.
- [ ] Leave the email field blank: the application still sends, and the admin's
      review card shows the address the account signed up with.
- [ ] Signed in as a member, `/apply` says there is nothing to apply for and shows
      no form.
- [ ] With SMTP configured, send the applicant a message from ⚙️ → Applications: **one** mail
      arrives, at the address the apply form gave, with the question quoted in it — and the bell
      row is the short sentence, without it. Nobody has ticked anything.
- [ ] Approve, then (on a second applicant) reject: **one** mail each, and it is the decision
      mail rather than the one-line copy. ⚙️ → Notifications sent counts one email for it.
- [ ] Read the foot of any of those three mails: it says why it arrived, and names no
      settings page — an applicant cannot reach one.
- [ ] The confirmation says whether anything will be emailed, matching whether
      SMTP is configured.
- [ ] The new applicant, signed in, reaches their own application and their bell
      and nothing else — no Feed, no Members.
- [ ] Send the same application a second time (two tabs, or the back button): the page turns
      into "Application sent" rather than leaving the form up.
- [ ] Once approved, `/apply` reads "You are on _burn_" and never flickers the between-burns
      sentence on the way. Leave that burn and join another by hand: it names the one you are
      on, and claims nobody added you to it.
- [ ] Take that member's roles off again (⚙️ → Members) and load `/apply` as them: it says the
      application was accepted and they are not a member at the moment, with the organisers to
      ask — not "You are in" beside a navigation holding nothing but the bell (#578).
- [ ] The group-link form offers no closing date before today, and says so rather than
      answering "Request failed" if one is typed anyway.
- [ ] Mint a group link under ⚙️ → Invites with a closing date and a cap of 2.
      Redeem it twice with different addresses: both get in, where a direct invite
      refuses the second. The list shows both names against the link and 2 of 2, and
      a third try is refused. Revoke it: the link stops working, both accounts stay.
- [ ] With Discord or Facebook configured, open a group link and take it up with the
      provider button: one round trip makes a member, and the invites list counts the
      arrival. The page does not tell a group link's arrival it is good for one person.
- [ ] Fill a group link's last place through the provider button: the next person through it
      is turned back to the login page saying the link has run out, and the list still counts
      what the cap allows and no more.
- [ ] As somebody who signed up through that provider and has no role yet — the pending
      applicant above — open a second group link and press the provider button: they come
      out a member, and the list counts the arrival against that link. Pressing it again
      leaves the link unspent, membership already being theirs.
- [ ] Their application now reads approved in ⚙️ → Applications, dated today, with no
      Approve or Reject left to press — where before it sat among the people still waiting.
- [ ] An application from a provider signup shows which door on the review card — for
      Discord the display name and the username in brackets — with a profile link only
      where the provider gave one, and a link to the account.
- [ ] Sign up through Discord: the apply form's "Your real name" starts empty rather
      than holding the Discord name; through Facebook it is filled in.
- [ ] Open that account from ⚙️ → Accounts (the name in the list): correct the name, change
      the login address, tick an allergy and clear the free text, set a password. Saved
      values survive a reload, the login form takes the new address, and the "Ways in" line
      says a password is there now.
- [ ] The admin's bell rings for the application. From the applications list,
      send the applicant a message; the applicant is notified and can reply.
      The exchange stays private to the two of them.
- [ ] Approve. The applicant gains membership, is joined to the coming burn, a
      card appears on the feed, and their bell says they are in. With no burn planned,
      the same page says every coming burn is open to them and claims no join. This account is
      the protocol's **member** persona from here on.

## Forgetting a password

- [ ] With SMTP configured and `PUBLIC_ORIGIN` set, `/login` offers **Forgotten your
      password?**; with either the mail server or `PUBLIC_ORIGIN` removed it says to ask an
      organiser and offers no link.
- [ ] With `PUBLIC_ORIGIN` set, ask for a link with `curl -H 'Host: evil.example'`: the mail
      still points at the real installation, and `evil.example` is nowhere in it.
- [ ] Give the member's address: the page says a link is on its way _if there is an
      account_, and the mail arrives with a link that is `/reset/<token>`.
- [ ] Give an address nobody has: the same page, the same wording, and nothing is posted.
- [ ] Follow the link, set a password of at least 10 characters: it signs you in and lands
      on the feed. The old password no longer works; the new one does.
- [ ] Open the same link again: it says it has been used, and offers a fresh one.
- [ ] Ask twice in a row and follow the **first** mail's link: it says the same, only the
      newest link being live.
- [ ] Open `/reset/nonsense`: it says the link is not recognised, and asks nobody for a
      password.
- [ ] Ask for a link, then set that member's password from their account under ⚙️ → Accounts:
      the link stops working, which is what an admin reset is for. Changing their login
      address there does the same.
- [ ] `grep` the backend's log output for the token you were sent — including the request for
      **the link you followed from the mail**, which is the page path and not an API call: it is
      `[redacted]` on every line, and the same holds for an invite link and for the calendar
      feed's `/calendar/<token>/schedule.ics`.
- [ ] Use the link, then open it again the way a second device would: it says it may have been
      used already, not that you mistyped it.
- [ ] Ask for a link, then edit that member under ⚙️ → Accounts without touching the address:
      the link still works. Change the address and it stops.

## Setting a burn up (admin)

- [ ] Create an event: name, slug, dates, daily hours, location, member cap,
      welcome markdown. The editor's preview matches what the homepage then
      renders.
- [ ] A second event with the same slug answers a slug conflict, not a generic
      error.
- [ ] Add lodging options (one with a small capacity) and helping options; add
      places (lanes) with emoji and colour; add meal slots and generate the
      sittings — generating again adds nothing and removes nothing.
- [ ] Seed the FAQ and the lead roles from a previous burn where one exists;
      seeding into a non-empty list is refused.

## Joining, and the stay

- [ ] The member's details page offers every coming burn; joining defaults the
      stay to the whole burn.
- [ ] Pick lodging; fill the small option with other accounts until it reads
      "— full" and refuses another taker — while never disabling it for
      somebody already in it.
- [ ] Tick helping options and add a write-in; save; reload; everything held.
- [ ] Leave the burn (unpaid): the stay and every signup at that burn are gone.

## The roster, payment, and places

- [ ] The member reads the roster: names, dates, lodging, allergies, payment
      status — no email column, no payment date.
- [ ] The member's own page shows payment status with no control to change it,
      and a member cannot record payment through the API either.
- [ ] The admin records a payment: the list reorders paid-first and the
      have-a-place line moves. Every unpaid member with a place is told the same
      thing, and everybody past the cap the same as each other — how many places
      stand empty while any do, and once none do, whether this member is holding
      one or on the waiting list. The notification opens that burn's roster, and a
      second payment does not say "full" again.
- [ ] On a burn with a cap of one and a single unpaid member, read that member's bell against the
      roster: the page says "1 of 1 members signed up, 0 paid" with them in it, and the bell says they are in
      one for now — not that there is a place left to go and win (#726).
- [ ] A paid member transfers their place to an unpaid one: the payment moves,
      the giver's stay is deleted, the taker is notified.
- [ ] A paid member gives up their place from Your details and leaves the payment to the hosts:
      the confirmation says there is no refund, their stay is gone, the next in line is told they
      have a place, and every organiser's bell says who left which burn. An unpaid member is not
      offered it.
- [ ] On the members page, the line under the count links to Your details, landing on that burn's
      section — "not coming after all?" when you are on the list, "Coming?" when you are not.
- [ ] With every place paid for and somebody waiting, un-record one of those payments: the
      waiting member is told the line has moved. Removing a paid member from ⚙️ → Roster does
      the same.
- [ ] With a cap of two, one paid member and two unpaid, have the middle one leave — from their own
      Your details, from ⚙️ → Roster, or by handing a paid place over. The one behind them is told
      they are in a place now, rather than left with "you are on the waiting list" while the roster
      says otherwise (#726).
- [ ] Do either of those on a burn whose dates have passed: nothing is posted to anybody's
      bell about its waiting list.
- [ ] The members page and ⚙️ → Roster both say how many are signed up against the cap and how
      many of them have paid — "26 of 42 members signed up, 8 paid." — and add ", 3 waiting"
      only where somebody is past the cap.
- [ ] As a member whose place is not paid for, every page but the members page carries a strip
      saying the fee needs paying, linking to the members page. **Hide for today** takes it away
      on this device, and it stays away on a reload; set the device clock a day on (or clear
      `sage-burner:payment-due-hidden` from local storage) and it is back. Once the payment is
      recorded it does not appear at all.
- [ ] ⚙️ → Roster → **Remind those who have not paid**: the subject and message come prefilled
      and can be edited. Sending says how many it reached — every unpaid attendee, the waiting
      list included, never the admin who sent it. Each gets a bell row with the subject that
      opens the members page, and, with SMTP set up, an email with the message and a button to
      the members page — even one who has switched every email off.
- [ ] ⚙️ → Events, on a burn whose dates have passed: **Meal times** lists the times with no
      clock, no bin, no add row and no **Fill the days in**, and says the burn has ended. On an
      open burn the whole editor is there.

## The programme

- [ ] The member offers a dream with no time — it lists as offered, not as an
      error. Another member drags it onto the grid; any member may move it. The dream's
      card says "put it in the schedule", and clicking that line opens the old and the new
      slot in the tester's own time zone. Drag it back to the pool and the line is gone.
- [ ] Withdraw a dream that has comments and a helper: it leaves the list, the grid and
      the feed, and turns up under "Recently withdrawn" on the Dreams page. Bring it back:
      it returns where it sat, comments and helper intact, and the thread says both acts.
- [ ] Offer two dreams, comment on both, and fold one into the other from its panel: the
      confirmation names both dreams and what moves; afterwards the survivor's talk holds
      both conversations in time order plus a "folded" note, the helper is told, and the
      folded one sits under "Recently withdrawn" saying where it went, with no way back.
      Reach **Fold into another dream…** by keyboard: opening it puts the cursor in the
      choice, and **Keep it apart** puts it back on the trigger, as Withdraw does.
- [ ] Hand the facilitator role to somebody coming; their initials show on the
      block and they are notified, and their notification opens that dream on that burn
      rather than the Dreams page. A hand up as helper notifies nobody for
      their own click.
- [ ] Meals: 👉 on a Lead, Help or Cleanup cell lists everybody with their count so far, as
      `Bea (1 L · 0 H · 2 C)`, and the counts move once somebody is appointed. The same list
      shows on a meal block opened from the schedule.
- [ ] The meal plan draws its own kitchen lane — cooking, eating, cleanup —
      and dragging a block moves the sitting. A dream cannot be dropped into
      the kitchen lane.
- [ ] At phone width the grid and the meal plan scroll internally under sticky
      headers; the page itself does not scroll sideways.
- [ ] On a burn that has ended, the admin's meal times refuse adding, editing and
      deleting, Generate lays no new sittings, and a single sitting can be neither
      added to it nor taken out.
- [ ] On a burn that has ended, dreams, lanes, meals and FAQ refuse writes;
      commenting still works.

## The feed, and talking

- [ ] The feed holds the protocol's history so far, every item a card with a 🔔 in
      its corner and a comment box under it, newest first. Nothing on the page is a
      one-liner with a chip at its tail.
- [ ] The chip row: first tap solos a kind, the URL carries the filter, back
      undoes it, clearing the last chip lands on everything. **Leads** is one of the
      chips and shows the roles.
- [ ] Add five songs in a row: the feed shows one item, "5 songs", listing them, each
      linking to its song, and **Show them as cards** opens the five cards in its place.
      Say something on one and reload: it stands on its own at the top, out of the fold,
      and the four left are cards.
- [ ] A lead role has a card: adding one opens it, taking the lead and handing it
      over add a line each, and saying something on it reaches whoever is on it.
- [ ] A generated meal plan puts **nothing** on the feed. Take a sitting's cooking on and
      its card appears, headed by the sitting's slot **and its day** — "Dinner · Sat 1" —
      and carrying the food idea; the **Meals** chip shows it. Do the same for the next
      day's Dinner: two cards, headed differently. A comment on it reaches whoever is
      cooking, and names the sitting the same way — and so does the bell line for being put
      on a crew or handed the lead.
- [ ] Ask a question in the FAQ: every attendee's bell but yours rings, and its card is
      under the **FAQ** chip with the ❓ line. Answer it as somebody else: the asker's bell
      rings, naming who answered, and the card grows a 💡 line and carries the answer.
      Reword the answer: no second bell line.
- [ ] Comment under a question on the FAQ page: the same conversation shows on its feed
      card. Follow the bell line for it: the FAQ opens with that question unfolded and its
      conversation showing.
- [ ] Comment on a dream's card; the same conversation shows in the dream's
      panel. Edit your own comment; delete it; an admin can delete anyone's.
- [ ] Mention the member by name from the picker — they are notified once, not
      also for the comment pile. Follow and mute a card and confirm the
      checkbox states what will actually happen.
- [ ] Post an announcement; reword it (one card, bumped); withdraw it — the card
      leaves the feed, and a reload does not bring it back.
- [ ] With the feed open in a second browser, take a meeting out of the diary in the
      first, then reply to its card in the second: the reply is refused with "Somebody
      took that out of the diary" and the card leaves the page, composer and all.
- [ ] With the same two browsers, take a comment back in the first and then, in the second,
      press ✏️ on that same comment and save: the message is "That comment is no longer
      there.", the card stays with everything else on it, and the comment goes from it.
      🗑️ **Take back** on an already-taken-back comment says the same.
- [ ] Stop the backend, type a reply on any card and press **Say it**: the message says
      something went wrong, the card stays, and what was typed is still in the box to
      send again.
- [ ] Heart a card somebody else announced: the count moves, nothing bumps, and **they**
      get a bell line saying you hearted it. Take it back — still one line. Heart your own:
      nothing at all.
- [ ] Heart somebody's dream from the **panel** on Dreams or Schedule, not from its feed card:
      the same line reaches them. The two buttons are one heart and say the same thing.
- [ ] The ♡ on a comment sits on the same line as the pen and the bin beside it, hearted or not.
- [ ] Heart a comment under any card: the ♡ fills, the count appears beside it rather
      than inside it, and whoever wrote it is told. From a second account, heart the same
      comment: the count is 2 and both faces are stacked.
- [ ] Press the faces-and-count: the list of who gave one unfolds under the comment,
      each row linking to that person's page. Press again and it folds away.
- [ ] Open somebody's page who has been on two burns and has talk on both: **What people say**
      holds one section per burn. Take them off one of those burns from ⚙️ → Members and load
      the page again: that burn's conversation is gone and the other is still there, matching
      what the feed shows.
- [ ] The lines the app wrote — "offered this dream", "is cooking it" — carry no heart.

## The songbook

- [ ] Paste a chords-over-lyrics song from ultimate-guitar as plain text: chord
      lines are recognised and the columns hold, monospace, in editor and page
      alike.
- [ ] At narrow-phone width the song wraps: lines break only where chords and
      words are both blank, no chord and no word is split, and every chord
      still sits over its syllable. The page does not scroll sideways.
- [ ] Transpose up and down: chords respell, the columns hold, and the stored
      song is untouched on reload.
- [ ] The editor suggests a capo; what is stored is what was chosen, shown
      beside the title.
- [ ] Name an artist on one song and leave another without one: the name shows
      beside the title in the book and under it on the song's page, "By artist"
      groups the named ones and puts the nameless last, and clearing the field
      takes the name off again.
- [ ] Autoscroll moves at the slowest speed setting, and the controls stay
      reachable at the foot of the viewport mid-song.
- [ ] Open a dream from the schedule at phone width: a ✕ sits top right, and it is still there
      scrolled to the bottom of a long one. Pressing it closes the panel; the pen and the bin
      are alone in their row, with no word beside them to press by mistake. The same ✕ is on
      the offer-a-dream form and on a meal dialog.
- [ ] At phone width the opened dream is a **page**: the bar is above it and the bottom nav below
      it, the list is gone rather than behind it, and the page scrolls as one. Widen past 45rem
      with it open and it becomes the panel over the grid again.
- [ ] Back closes it, and the address bar loses `?dream=` when you press the ✕. Open a dream,
      close it, and press Back: it does not reopen.
- [ ] The same holds for a meal block on the schedule (`?meal=`), and for a dream opened there.
- [ ] Tap an empty slot to offer a dream: that one is still a dialog at phone width. Type
      something and press the ✕ — it asks before throwing it away. **Back still loses it**, which
      is #768.
- [ ] Open a dream from the bottom of a long list: it arrives at the top, with the bar above and
      the tabs below, rather than keeping the list's scroll.
- [ ] Follow a dream's notification into a cold tab: no ember rectangle is drawn around the page.
- [ ] Follow a dream's push notification from a cold start: the dream is the page, with the
      navigation on it.
- [ ] Take a song out: it asks first, saying where the song goes; restore it
      from "Recently taken out".
- [ ] The song's card is on the feed; song news notifies only those who turned
      `song_added` on.

## The bring list

- [ ] ☰ → Bring list on a burn nobody has added to: one line, "Nothing on the list yet — add the
      first thing below.", and neither half's heading (#544).
- [ ] Add something without ticking "I am bringing this myself": both headings appear and it lands
      under "Nobody is bringing these yet".
- [ ] Put your hand up on it from a second member's account: it moves to the
      half below, and the member who asked is told somebody is bringing it. A
      second hand on the same item tells them nothing more.
- [ ] Two hands to one item both show; ✕ takes one off and tells that person,
      never yourself.
- [ ] Reword your own item — the pen is offered on yours and not on somebody
      else's; an admin has the bin on any and the pen on none.
- [ ] Take an item off: it leaves the list, and its card on the feed says so
      with the conversation kept.
- [ ] 💬 opens the item's conversation on the list page; the same comments show
      on its card on the feed.
- [ ] From an account that has not joined the burn, 🙋 says to join the burn and
      links to the details page rather than refusing — from an opened dream panel and
      a meal dialog as well as from a page, since that is where it is pressed.
- [ ] On a burn nobody has joined yet, the lead-role, meal-crew, bring-list and helping 🙋 are
      all offered (and the appoint control is not, there being nobody to appoint). A chore's cook
      offers neither.
- [ ] Leave the burn with a pledge outstanding: the hand is gone from the item
      and the item is not.

## The rideshare board

- [ ] ☰ → Rideshares, post a journey: a card appears on the feed under the **Rides** chip,
      headed "Looking for a lift from <where>" (or "Offering a lift from <where>" for an
      offer), with the when on it — the seats too on an offer — and the notes under it.
- [ ] A second member who is coming to that burn and has turned `ride_posted` on is told
      "<you> is looking for a lift from <where>"; you are not told about your own.
- [ ] 💬 on the row opens the journey's conversation on the board; the same comments show on
      its card on the feed, and the poster is told about a comment somebody else leaves.
- [ ] Take a journey down: it leaves the board and its card leaves the feed.
- [ ] With a journey posted, leave the burn (or hand a paid place over): the journey leaves
      the board and its card leaves the feed.
- [ ] As a member who has not joined the burn, post a journey: you are told to join first,
      with a link to your details.

## Build

- [ ] ☰ → Build, add a project under **Realities**: it lands at the end of that header, and a
      card appears on the feed under the **Build** chip. A second member who is coming and has
      turned `build_added` on is told "A new build project: <title>"; you are not.
- [ ] Edit it and move it to **Nice to have**: it lands at the end of that header, and its
      card says "moved it to Nice to have".
- [ ] With two projects under one header, move one with ▲/▼ and by dragging: the order holds
      after a reload.
- [ ] 🙋 on its Lead takes the lead; 👉 on Helpers appoints somebody else, who is told. The
      card says who is leading and helping.
- [ ] Add three checklist lines as Bonus, Good and Needed: they list Needed, Good, Bonus. Tick
      the Good one: it greys and strikes through where it stands, and the feed card gains no
      line.
- [ ] With the page open in two tabs, edit the description in one and save, then edit it in
      the other: the second save is refused, showing the first tab's words. Ticking a line in
      one tab does not make an edit in the other refused.
- [ ] 💬 on the project opens its conversation; a comment from a second member reaches whoever
      added, leads or helps with it. ♡ on the page and on the feed card is one heart.
- [ ] Take it off: it leaves its header and its card leaves the feed, and it is listed under
      **Recently taken off**. Bring it back: it returns at the end of its header with its
      checklist, its people and its conversation.

## Food

The pages of the pantry and the shopping list are hidden until Grotti is connected, so start with
the first check. Grotti runs from its own checkout: `pnpm build`, `pnpm seed <folder>`, which prints
cookies to sign in with, then `DATA_DIR=<folder> PORT=3100 node apps/backend/src/server.ts`. Use
`localhost` for one of the two and `127.0.0.1` for the other, so that they are two sites. The checks
further down that name **From the pantry**, **Special for a meal** or **Bought** are for a burn with no
list chosen, and the import is for a pantry that Grotti does not keep: with Grotti connected it is
refused and says so.

- [ ] Before connecting: no Pantry and no Shopping list in ☰, and no **Shopping list** link on
      Meals. `/pantry` says it comes from Grotti, with a link to connect it for an admin only.
- [ ] Count some things through `PUT /api/pantry/:id/stock` first. Then ⚙️ → **Grotti** as an admin:
      type its address, press **Connect**, allow it in Grotti, choose the household and **Add the rooms and amounts
      from here**. The move runs by itself; afterwards
      Grotti has every room and thing, the counts have the names of who made them, and the
      ingredients of the sittings still point at the same things.
- [ ] Copy a few things to another household in Grotti by hand, in rooms with other names, and connect
      to it with **Keep the rooms and amounts that Grotti has**: each of them has one room and one
      amount, the one from Grotti, on both sides. One that is called "Cumin (spiskummin)" here, and Cumin
      with the other name Spiskummin there, is one thing afterwards.
- [ ] Connect as somebody who only belongs to the household: the move stops and names the rooms that
      cannot be added. Nothing here has changed.
- [ ] Make a new list for a burn. What its sittings and hearts ask for is on it in Grotti within a few
      seconds, less what is at home. Change an amount on a sitting: the list in Grotti follows.
- [ ] As another member, count a thing with **Inventory management** on: Grotti shows the count with
      that member's name.
- [ ] As an admin, count a thing in one room and let the pen give it another room instead: the count is
      in the new room and nowhere else, here and in Grotti. Count one that is in no room, and give it a
      room: the same.
- [ ] Add a thing in Grotti and use it on a sitting: Meals, the list of things to choose from there and
      the shopping list say that its allergies are not checked. Save its form on Pantry, and they stop.
- [ ] Tick two things in ☰ → Shopping list. Put one away in a room, and the count of that room goes
      up. **Clear without counting** the other. Change a sitting, wait, and reload: neither is back.
- [ ] Tick three things and press **Put everything away…**, on a phone too: each has its room, amount and
      unit filled in. Change one amount, untick another thing and press **Put it all away**. The counts of
      two rooms go up, in your name in Grotti as well, and the thing that was unticked is still in the cart.
      With one thing in the cart the button is not there.
- [ ] Open that form on two phones, tick one more thing in Grotti, and send the form from both: the second
      says that the things had already been put away, and each count has gone up once.
- [ ] Press **Need more** on a thing: it is on the list in Grotti as added by you. Press it again and
      it is gone. Press it once more and buy it in Grotti: the flag here clears.
- [ ] Stop Grotti: both pages open within a few seconds with what was there and say from when it is, and
      counting says that Grotti did not answer and it may not have been saved. Start it again, and
      what was changed on a sitting meanwhile gets there.
- [ ] Choosing the household, the page says first that every member here will see all of its pantry and
      everything on a list that a burn uses. In a household with things of its own, open Pantry and
      Shopping list as a member who is not an admin: it is all there.
- [ ] End the connection in Grotti, under the connected apps of whoever connected it. Within a minute
      the bell of every admin has one line about it that opens ⚙️ → Grotti, and no other member has one. Wait
      a few minutes: still one. Connect again, end it again: a second line.
- [ ] Delete the list of a coming burn in Grotti, then open the shopping list of that burn. Within a
      minute the bell of every admin names the list and the burn, once.
- [ ] **Disconnect Grotti**: the pages are hidden and `GET /api/pantry` still has everything. Connect the
      same household again and choose the same list: nothing on it is doubled, and no amount in the
      pantry has changed, also for something that was put away in Grotti.
- [ ] Stop Grotti, put back a copy of its data folder from before the move and start it again. Within a
      minute the pantry has moved again, with every room, spot and count.

- [ ] ☰ → Pantry as a member: the seeded list is there, ordered by name, with where each
      thing lives beside it — the room and the box, rooms apart by a middot — and no buttons on
      the row at all. Searching narrows it as you type; the chips show one kind at a time, and
      **Not counted** shows only what nobody has answered for.
- [ ] Press **Inventory management** at the top: the count buttons, **Need more** and (as an
      admin) the pen and the bin appear on every row. Press it again and they go. On a wide
      window the overview row is one line, with where it lives and the state at the end of it;
      narrow the window under about 45rem and that drops to a second line under the name.
- [ ] With **Inventory management** on, press **Plenty** on a row: it lights, and "Counted by
      <you> · <when>" appears under the name. Press the lit one again and both the answer and
      the line go. Turn the toggle off: the row now reads `plenty` in words after where it lives,
      and `need more` beside it for anything flagged.
- [ ] Press **Some**: an amount box appears with the thing's unit beside it. Type a number and
      press Enter (or leave the box) — it sticks after a reload. The box is not offered beside
      Plenty or Out.
- [ ] As a member, there is no Add form, no pen, no bin and no **Taken off** section.
- [ ] As an admin: add a thing, naming its kind, unit and the rooms and boxes it lives in; it appears in the
      list. Add a second one with the same name in different capitals — the page says something
      is already called that and offers renaming or restoring, rather than "could not add that".
- [ ] ⚙️ → **Pantry places** as an admin: the rooms are listed in Grotti's order with how many things
      each holds, and a link to change them there. Rename one in Grotti: its new name is on the
      Pantry page after a reload, with everything still in it.
- [ ] Pantry as a member, with a room chip pressed: only what is in that room is listed, in box
      order — `R2` before `R10`, and anything with no box last — with the box large beside the
      name and the count buttons under it. Reload the page: the room is still chosen, because it
      is in the address. Press the lit chip again to come back to the whole list.
- [ ] Tap a box in that view and type another: it sticks after a reload. Press ✕ on a row: the
      thing leaves that room only — it is still on the whole list, and still in any other room.
- [ ] **Put something in the …** at the foot of that view: type a few letters, and only things
      not already in this room are offered, each saying where it is now. Take one, name a box,
      and it joins the walk. As a member, a name nothing is called says to ask an admin; as an
      admin, the last row fills the Add form in with that name and this room ticked.
- [ ] As an admin, the pen turns a row into its fields and Save puts it back changed; the
      bin asks first and then moves the row to **Taken off**, where Restore brings it back with
      its count intact. A member does not see the withdrawn row at all.
- [ ] `pnpm --filter sage-burner-backend pantry:import <file.tsv>`, whose first line names
      `name`, `kind`, `unit` and then one column per room (`Kitchen`, `Cellar`, …): it says how
      many were added and how many updated, a row already on the list keeps its count, the cells
      under a room show up as boxes on that row, and a file with a kind nobody named is refused
      naming the line.
- [ ] The same file with a column naming no room: it is refused before anything is written, and
      the message names that column.
- [ ] The same file with a last column, `need more`, and a word in one row's cell: that row comes
      back from the import with **Need more** lit and no name beside it, and nothing else on the
      list is flagged.
- [ ] Meals, as a member who has joined the burn: below the plan are **What do you want for
      breakfast?**, **Snacks** and **Around the house**, each thing with the faces of who
      hearted it and the count, most wanted first. Press a heart: the count goes up and your
      own face joins it; press it again and both go. Spices and staples are not listed there.
- [ ] From an account that has not joined the burn the heart is still offered, and pressing it
      says to join the burn and links to the details page rather than refusing.
- [ ] Leave the burn with hearts given: the counts drop by one.
- [ ] ☰ → Pantry with a burn chosen in the bar: every row carries a heart, spices included.
      With no burn in the bar there is no heart anywhere on the page.
- [ ] Meals → **Shopping list**, or ☰ → Shopping list: every hearted thing that is not
      _plenty_ is there with how many want it, what the pantry says is in the house and where
      it lives. Nothing nobody asked for is listed. **Show the n things there is enough of**
      unfolds the _plenty_ ones and hides them again.
- [ ] Tick something off in one browser with a second browser open on the page: within a
      minute it is under **Bought** in both, with who bought it and when. Untick it in the
      second: it is back on the list in both. Two browsers ticking the same thing name the
      first of them.
- [ ] **Copy as text**, then paste: one line per thing to buy with its amount, what asked
      for it and where it lives, and nothing that is bought or already plentiful in it.
- [ ] Meals: every sitting but a chore has an **Ingredients** link under its food idea, with
      the number written so far in brackets; it opens that sitting on the Programme grid.
- [ ] Open a sitting from the Programme grid: under the crews is **Ingredients**, with
      **Feeds [n] people** and a line saying which day the shopping list counts for and how
      many are there. Type a few letters in the add box: the pantry narrows as you type, each
      match showing its unit, where it lives and what is there. Arrow down and press Enter —
      only an amount is asked for, in the pantry's own unit.
- [ ] Type something the pantry does not have and take **Use "…" as written**: a unit is asked
      for as well, and the line appears marked _special buy_ rather than _pantry_.
- [ ] Change a line's amount and leave the box (or press Enter): it sticks after a reload.
      Leave it empty and the line reads _to taste_. The ✕ takes a line off.
- [ ] Set **Feeds** to 10 and write 1 kg of something. On the shopping list that thing now
      says what to buy for the people there on that sitting's day — for twenty of them, 2 kg.
- [ ] Join the burn with an arrival date after the first sitting's day, or a departure before
      the last: the note above the list names a different number for each day, and the amounts
      for the sittings on the days you miss are lower than the others.
- [ ] Type 40 into **Buying for**: every amount goes up at once; empty it and they go back.
- [ ] A special buy from two sittings is one row under **Special for a meal**; ticking it
      marks both, and it moves to **Bought** only once every line of it is ticked.
- [ ] As an admin, with the same special buy written on two sittings of a burn still to
      come: at the foot of the Pantry page, **Written on sittings, not in the pantry**
      lists it once with "2 sittings" and one of them named. Press **Promote**: the add
      form above fills in with that name and unit and says what saving will do. Choose a
      kind and save — the thing is on the list, the row is gone, the page says how many
      lines now point at the pantry, and both sittings show it as a pantry pick with
      their amounts intact and the sitting's card saying what it needs changed.
- [ ] Promote one, change **Counted in** before saving and press **Add it**: nothing is
      saved yet — an **Adjust the amounts** step appears in place of the button, one row per
      line, each naming its sitting and what it was written as, with a box in the new unit
      prefilled with the old figure. Put **Counted in** back to the unit the lines were written
      in and the step goes, leaving **Add it**; change it to a third unit and the step is back
      with what you typed still in the boxes. **Back** returns to the form with everything still
      filled
      in. Press **Add it** again — the boxes still hold what you typed, not the figures they
      were seeded with — change one box, empty another and press **Promote**: the thing
      is on the list, the page says how many lines now point at the pantry, and those sittings
      show the amounts you typed — the emptied one reading _to taste_.
- [ ] With nothing written by hand on any burn still to come, the section is not there
      at all — no heading over an empty list. As a member it is never there.
- [ ] The sitting's card on the feed says the plan was edited **once**, however many lines you
      wrote, and nobody is notified. Ticking something in the shop adds nothing to the card.
- [ ] On a wide screen the shopping list is a table — Thing, Need, Have, Buy, where it lives,
      what asked for it; narrow the window under about 45rem and it becomes rows again.
- [ ] As an admin, add **Nuts** to the vocabulary under ⚙️ → Allergies (the seeded five do not
      include it), then the pen on ☰ → Pantry's **Cashew** offers the allergy list as chips:
      tick **Nuts** and Save. The row carries a small **Nuts** mark from then on, and every
      member sees it. A member has no chips.
- [ ] Tick **Nuts** on a member whose stay covers the Saturday, then open Saturday's dinner
      from the Programme grid and add Cashew: under the line is "1 of the [n] here on Saturday
      cannot eat this", naming them, and the name links to their page.
- [ ] Move that member's departure to the Friday: the warning goes. Move it back and it
      returns. Somebody on the waiting list is never counted.
- [ ] Write something under **Other** in a member's allergies: the sitting gains one line
      below the warning saying how many more wrote something, linking to the Members page —
      and what they wrote is nowhere on the sitting.
- [ ] ☰ → Pantry: press **Need more** on a row nobody has hearted. It lights in ember and
      "Need more, asked by <you> · <when>" appears under the name; the count beside it is
      untouched. Press it again and both go. It is there with no burn chosen in the bar.
- [ ] Count that same row **Plenty** and press **Need more** on it: the shopping list has it
      under **From the pantry** saying "the pantry says: need more", rather than folded away
      under **Show the n things there is enough of**. Tick it bought and reload the Pantry
      page — the flag is gone, and unticking it does not bring the flag back.
- [ ] As an admin, put a **Note** on **Beans, black** through the pen, saying that the kg is a
      dry weight and what it comes to in dl, and save. A small info icon appears after the kind
      on that row, in both toggle states and for every member; clicking it opens the sentence
      and clicking again closes it. No other row has one.
- [ ] Open a sitting from the Programme grid and type "beans" in the add box: the note shows
      under the matches while **Beans, black** is the one highlighted, and stays beside the
      amount box once it is taken. The line, once written, carries the same icon after its name.
      The shopping list says nothing about it.
- [ ] Narrow the window to 390px and open the note on a pantry thing whose name fills the line,
      the note being 60 characters: the bubble stays inside the screen —
      `said.getBoundingClientRect().right <= document.documentElement.clientWidth` — and
      `document.documentElement.scrollWidth` is still 390. At 1280px, open the same note on a
      written line in the sitting panel: the bubble's right edge is inside `.dream-panel`.
- [ ] `pantry:import` a sheet with a `note` column: the cells land on the rows, and a row whose
      cell is empty keeps the note it already had. A row whose note runs past 500 characters is
      refused naming the line and the length, and nothing is written.
- [ ] Type "cash" in the sitting's add box: the **Nuts** mark shows beside the match.
- [ ] The shopping list on a wide screen: the _Asked for by_ cell of Cashew says "1 cannot
      eat this".
- [ ] Retire **Nuts** under ⚙️ → Allergies while only pantry rows carry it: it goes, and the
      marks go with it. Retire one a member has ticked and it is refused instead.

## Being told

- [ ] The bell: a panel on a wide screen, a page (`/notifications`) on a phone;
      opening either marks things seen.
- [ ] Without opening the bell, follow a notification's own link — a dream card from
      the bell's list, or "What's new" on the redeploy bar. The badge drops by one on
      arrival, and only that notification loses its emphasis.
- [ ] While the redeploy bar is up, press the bell on a wide screen — on `/notifications`
      too, the page the bell's own href points at: the panel opens where it always does
      rather than reloading the page. Follow a link from it, and that is a full load, the
      bar gone on arrival.
- [ ] Leave that page open and cause a second notification for the same thing from
      another browser: the badge appears while the page is up, and clears itself
      within a minute — when the page has refetched and is showing the change.
- [ ] Switch a category off; cause that event; neither bell nor push arrives.
- [ ] Switch **Somebody hearts something you wrote** off, have somebody heart your comment:
      nothing arrives, and the heart is still saved.
- [ ] Turn on "any dream" comments, then mute one card from its bell: a reply there
      rings nothing, while a reply on another dream still does.
- [ ] Heart a card with more comments than it shows: the count fills and the card
      stays folded, "show the whole thread" still offered. The same for a heart on one
      of the comments it does show.
- [ ] Subscribe to push in one browser; a notification tapped lands on the
      right page in the open app rather than a new window.
- [ ] Any of the emails — the test message, an invite, a notification — arrives wearing
      the installation's name, the app's colours and its serif body, with the action as a
      filled button. Read it in a client with images off: nothing is missing, because there
      are none. Read it as plain text: the same words, and every link on a line of its own.
- [ ] Read one on a phone, or at a 360px window: the card fills the width rather than
      sitting in the left half of a wider page with the type shrunk to fit.
- [ ] With SMTP configured, ⚙️ → Settings offers **Send me a digest of the last [24] hours**.
      Press it: a digest of the last day's feed arrives — the same headings as the chips on
      the feed, a card as one line saying who did what, and a card somebody only commented on
      as "+N comments" rather than the comment itself. Change 24 to 1 and press again: less,
      or a note that nothing has happened in that stretch. Neither press changes when your
      real digest next goes out.
- [ ] Give one section more than five things to say — six songs into the songbook, say — and
      press it again: the section lists five and ends with "and N more", which opens the feed
      already filtered to that section's chip.
- [ ] Put a lead role of the same name on two burns and press it again: the two lines read the
      same but end with different burns, and each opens its own. A song's line says "Songbook".
- [ ] Announce something and press it again: the Posts line is a link, and it opens the feed
      with the Posts chip lit. It lists posts from every burn — the feed has no burn filter, and
      the `burn` in the address only moves the selector.
- [ ] Read the same digest as plain text (most clients offer it, or look at the raw message):
      the footer carries "Your details → Notifications" on its own line above the address,
      rather than the address alone.
- [ ] Raise a talking point from a second account with **every** notification category
      switched off on your own. The digest preview still carries it: it is the feed, not
      your notifications.
- [ ] With SMTP configured (⚙️ → Settings), the test message goes to the
      admin's own address, and the Email column appears on the notification
      settings — unticked for every kind until asked, bar **News about your
      application**, which starts ticked. The digest below the tables is the other
      thing there that starts on.
- [ ] Your details → Notifications shows four collapsed sections rather than a row per
      category. **A new version of the app is out** has no expander — with one category in
      it, its header row is the row.
- [ ] On an account that has never saved: **What happens to you** is plainly ticked, every
      one of its kinds being on by default, and **What others are doing** is **mixed**,
      `meeting_scheduled` and `faq_asked` being the two of its kinds that are on. Press the mixed one: every
      row under it comes back ticked, and one save went out. Press it again: all off.
- [ ] Open a section and untick one row: the switch above it goes mixed without a reload.
- [ ] Open the ⋯ on the **last** row of a **full** bell panel: the menu opens upward and both
      entries are inside the panel and clickable. On a row near the top it still opens downward.
- [ ] With only one or two notifications in the bell, open the last row's ⋯: nothing is drawn
      above the panel's top edge, and scrolling the panel brings the whole menu into view.
- [ ] Escape with a row's ⋯ open shuts the menu and leaves the bell panel open, with focus back
      on the ⋯. A second Escape shuts the panel.
- [ ] On the bell panel and on `/notifications`, a row's ⋯ offers two things. **Stop telling
      me about this** names the kind; press it, and a line under the panel says which kind was
      switched off, and that kind is off in both columns on the details page. **Remove this
      notification** takes the row off, and a reload does not bring it back — with an unseen row,
      the count above drops with it.
- [ ] In a browser with push off, tick a category on the details page: a strip appears at the
      bottom of the window offering to turn notifications on here.
- [ ] Without dismissing it, go to the feed and tick "Notify me on similar" in a card's 🔔:
      the same strip is raised — and switching one _off_ raises nothing.
- [ ] Press "Do not ask me here". Tick another category, on either the feed or the details
      page: no strip, this time or after a reload. In a different browser, ticking one raises
      it again.
- [ ] Raise the strip and then log out without answering it: it goes with the session rather than
      standing over the signed-out homepage, where its button would ask the browser for permission
      and then meet a 401 (#588).
- [ ] In a browser with push off, open `/notifications`: a slim strip at the foot of the
      list offers **Turn on**, and pressing it subscribes from there. With push already on
      here, or with the browser blocking notifications, there is no strip.
- [ ] Press the strip's ✕: it goes. Reload — still gone. Close the browser, open it
      again and return: the strip is back. After "Do not ask me here" on the other strip,
      it stays away.
- [ ] Take up an invite in a browser with push off: the welcome offers "Notify me here",
      and accepting it subscribes without a trip to another page.
- [ ] With SMTP configured, Your details → Notifications carries **A summary by email when
      you have stayed away**, set to _Every day_; without SMTP the whole control is absent.
- [ ] Set it to _Never_ and reload: it is still _Never_. The digest itself needs a clock —
      an approved account, something on the feed, no visit for a day, and the sweep run in
      the small hours — so `digest.test.ts` is what covers when one goes out.
- [ ] ⚙️ → Notifications sent lists what has gone out, newest first, with the number told,
      the number who had the category off, and the devices that took it. Cause a burn-wide
      notification: it is **one** line whose "Told" is the number attending, not one line
      per person.
- [ ] Write `@everybody` in an announcement, a bring item's comment and a talking point: each
      is **one** line under "Somebody names you", not one per person named.
- [ ] With no mail server set up, tick an Email box and cause that notification: the line's
      **Emails** column stays at 0, nothing having been posted.

## Meetings

- [ ] ☰ → Meetings, on a burn you are attending: raise a point. It appears under **Open
      points** with your name, and on the feed as a card whose first line is "raised this".
- [ ] Comment on that card from the feed: the comment shows on the point's thread on the
      Meetings page too — it is one thread, not two.
- [ ] Record a decision on it, with a "where was it decided". The point moves to
      **Addressed**, the decision shows on the card, and the feed card gains a `⚖️` entry
      carrying the decision itself.
- [ ] Press **Reopen**: it goes back to Open points and the decision is gone from both.
- [ ] Put a meeting in the diary with a start and a joining link. The banner names it, the
      link opens it, and leaving the end blank means it runs an hour.
- [ ] Press ✏️ on it: the form opens filled in with what it already says, and saving moves it.
      A link that is not `https://` is refused.
- [ ] Put a second and a third meeting in, further out. Each line in **Also in the diary** has
      its own ✏️, editing one leaves the others closed, and pressing the same ✏️ again shuts
      the form. Editing one that has already been works the same way.
- [ ] The feed carries a **card** for it, headed with the meeting's name and carrying
      "put it in the diary". Comment on it, heart it, and use its 🔔 — a meeting is not a
      second-class thing on the feed. There is no separate line beside the card.
- [ ] Comment on that meeting's card from the feed: on the Meetings page the meeting's 💬
      shows the comment — one thread, not two. A line further down the diary has its own 💬,
      opening that meeting's conversation. The notification a second member gets for the comment
      opens the Meetings page with that meeting's conversation already open.
- [ ] Take the meeting out of the diary: its card goes off the feed with it, and so does what
      was said on it. The same for a talking point.
- [ ] Move the meeting: the card says "moved it" and comes back to the top. Moving it again
      does not stack up a second line. Rewording its note rewrites the paragraph under the card head
      without bumping the card or adding a line.
- [ ] Subscribe to the burn's calendar feed: the meeting is in it beside the dreams, with the
      joining link as its description — and the note you typed is nowhere in the file.
- [ ] A meeting whose time has passed moves under **Meetings that have been**, and one that is
      running right now stays in the banner with its Join link.
- [ ] On a burn that has ended, raising a point and recording a decision are both refused.

## Taking something back

- [ ] Announce something, then take it back with 🗑️ — the same bin every other card offers.
      The card goes off the feed as it is pressed, and is not there after a reload either:
      not at the top, and not where it was.
- [ ] The same for a dream withdrawn, a bring item taken off the list, and somebody leaving
      the burn — each card leaves the feed with the thing it is about.
- [ ] Take a song out of the book: its card goes too. Put it back and the card returns,
      carrying what was said on it while it was out.

## Nothing goes without asking

- [ ] Press 🗑️ on the meeting in the diary: it asks, naming the meeting, and nothing happens
      until **Take out of the diary** is pressed. **Keep it** leaves it alone, and the bin is
      offered again.
- [ ] The same on a talking point, a bring item, a ride, a place, an allergy item, a song
      category, a lodging option, a meal slot, an application question, a comment, an
      announcement, an invite (Revoke), a passkey, a linked provider, a way of being reached,
      your picture, the app icon, the banner, the mail server and a provider's settings.
- [ ] A heart, a raised hand, and taking yourself off a crew do **not** ask — pressing again
      undoes them.

## The calendar

- [ ] The Schedule page carries the feed link — `webcal://` to follow, `https`
      to copy — for the burn in the bar.
- [ ] Subscribe in a real calendar client: the scheduled dreams and meals
      appear with title, time and place; nothing personal — no contacts, no
      allergies, no payment.
- [ ] Choose "Nowhere yet" on a scheduled dream: both times empty with it and stay shut
      until a lane is chosen, the dream lands back in "Not placed yet", and the feed no
      longer carries it on the next fetch.
- [ ] Rotate the token: the old URL stops answering, the new one works.

## The icons

- [ ] Every control is a line drawing in the colour of the text beside it — the pencil,
      the trashcan, the hand, the menu, the toolbar's link, list and picture. Nothing
      coloured is a button except the heart and the bell.
- [ ] The pages keep their emoji: the phone's bottom bar, the drawer's entries, the
      marks on a feed card's entries and the before/during/after phases on Leads.
- [ ] The top bell is 🔔, dim with nothing unseen and full-strength with a count on it when
      something is.
- [ ] A card's bell says its position out loud as well as showing it: with a screen reader, or by
      reading the `aria-label`, the button is "Notification settings for <what>, on" or "…, off"
      (#675). 🔔 and 🔕 differ by one diagonal stroke, so the mark alone is no use to anybody who
      cannot see it.
- [ ] A card's bell is 🔔 where either of its switches is on and 🔕 where neither is — tick one
      and it lights without a reload.
- [ ] Ticking a category on a card near the bottom of a phone screen raises the push strip
      **over** the still-open menu, and its offer can be pressed without dismissing anything.
- [ ] Hearting something fills ♡ to ❤️‍🔥 — the heart is the one control that is not a line
      drawing — and taking the heart back empties it.
- [ ] In dark mode every icon is still legible, and hovering a control still lightens it.

## The composer

- [ ] A comment box's toolbar is five wide: **B**, _I_, link, list, picture. There is no
      _Add a picture_ under the box.
- [ ] The picture button opens a file picker and the chosen picture lands at the end of
      the body; pasting one and dropping one on the box still do the same.
- [ ] Tab to the picture button: the ring is drawn around the button, not around the toolbar.
- [ ] While it is going up, the note below the box says a picture is on its way and the
      picture button is dimmed. Choosing an SVG says so below the box, not in the toolbar.
- [ ] Choosing two at once puts two placeholders in the box and the note reads _Sending
      pictures…_ rather than naming one.
- [ ] Every longer box wears the same editor — a card's comment box, the rewrite box under
      ✏️, a meeting's notes, a bring item's "anything else", the welcome text, and the
      applicant's box on `/apply` — each with **Write | Preview** over it and a footer under
      it. The song sheet and the application answers are plain boxes, and say nothing about
      markdown.
- [ ] Press **Preview**: the footer keeps _Markdown is supported_ and drops the picture half of
      the sentence, there being no toolbar and no textarea to paste into while it is showing
      (#719). **Write** brings both back.
- [ ] **Preview** renders what **Write** holds, and an empty box previews as _Nothing
      written yet._ rather than blank. Switching back keeps what was typed.
- [ ] Say something on a card with **Preview** showing: the box empties and comes back to
      **Write**, rather than sitting on _Nothing written yet._
- [ ] The toolbar's controls name the box the way it is labelled — _Bold in what you said_
      under a comment's ✏️, not _Bold in Rewrite what you said_.
- [ ] The footer's _Markdown is supported_ opens `/formatting`, which reads the same signed
      out. Every example's right-hand column is what its left-hand column renders to.
- [ ] The picture half of that footer is there only where pictures are — present on a
      comment, on **How to pay** and on the **welcome text**, absent on the applicant's box.
      It draws the same outlined icon the toolbar's button does, not a coloured emoji.
- [ ] A picture put in the **welcome text** is drawn on the homepage while signed out, in a
      private window that has never signed in.
- [ ] Press a 🗑️ anywhere: focus is on the confirming button, and pressing **Keep it** puts it
      back on the 🗑️.

## The nav on a wide screen

- [ ] A member sees a column of pages down the left on load, with every page in it —
      Feed, Members, Schedule, Leads, Meals, FAQ, Songbook, Rideshares, Bring list,
      Pantry, Shopping list, Meetings, and the map where one is set, which still opens away. The top bar carries
      the brand, the burn selector and the corner, and no page links at all.
- [ ] The page you are on is marked in that column.
- [ ] Press ‹ at the top of it: the column goes, ☰ appears at the leading edge of the bar and
      focus lands on it. Reload: still gone. Press ☰: it is back, and a reload keeps it back.
- [ ] With the browser window made short — under about 500px tall — the column scrolls, so
      Meetings at the bottom of it can be reached **by the column's own scroll**, with the page
      itself left at the top. This is the check for `--header-height`: if the column's own scroll
      runs out before Meetings is on screen, the token no longer matches the header's real box
      (#721). Try it again with the browser's font size set large.
- [ ] Signed out, there is no column and no ☰.

## On a phone

- [ ] Below 45rem a member gets the six-icon bottom bar; the top bar keeps ☰,
      the brand and the session corner, and nothing wraps. The burn selector
      appears once there are two burns — `Layout.tsx` renders it only above one,
      and the admin steps above leave exactly one, the second create being a
      slug-conflict check.
- [ ] The top bar slides away scrolling down a page and returns on the first
      scroll up.
- [ ] ☰ opens the drawer over the page, naming every page in the sidebar's
      order: Feed, Members, Schedule, Leads, Meals and FAQ first, matching the
      bottom bar left to right, then Songbook, Rideshares, Bring list, Pantry, Shopping
      list, Meetings and the map when one is set. The page you are on is marked. Backdrop, ✕
      and Escape all close it and focus returns to ☰.
- [ ] At 360px nothing anywhere scrolls the page sideways — the Leads page's copy-from form
      among them, which shows only while a burn has no roles yet and another burn has some, so
      set that up before looking.

## Installing, offline, and the installation's face

- [ ] The app offers to install; the home-screen tile wears the uploaded icon
      (upload one under ⚙️ → Settings), and the browser tab wears it too, with
      a dot while the bell holds something unseen.
- [ ] In Chromium, the by-hand instruction never appears: on first paint there is
      either nothing or the Install button, and once the app is installed, opening
      the site in an ordinary tab offers neither. In Safari or Firefox the
      instruction is what shows.
- [ ] As the applicant persona, the notification settings' "not available on this
      page" note carries no FAQ link — the FAQ is a guarded page.
- [ ] Offline, visited pages render from cache; signing out deletes the cached
      data (an offline reload after sign-out shows no roster).
- [ ] `/changelog` lists what changed, newest first, and the deploy
      notification links to it.
- [ ] With the redeploy bar showing, follow "What's new" (or the notification that
      leads there): the page loads afresh and the bar is gone on arrival.

## Guard spot-checks

- [ ] Admin routes (`/api/admin/...`) refuse the member persona.
- [ ] The member cannot write anybody else's name, contact or allergies.
- [ ] The applicant persona (pre-approval) is refused everywhere but their own
      application, the private message thread on it, passkeys and bell.
- [ ] A raw `<script>` typed into a comment, a dream title or the welcome text
      renders as text, never as markup.

## What to do with a failure

A failed check is an issue, filed with the step, the persona, the viewport and
what happened instead. A check that can be made an automated test should be —
and then leave the protocol, per the rule at the top.
