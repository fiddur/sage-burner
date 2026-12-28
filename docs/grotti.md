# Grotti

[Grotti](https://github.com/fiddur/grotti) keeps shared shopping lists and the pantry of a
household. This app shows its pantry and its lists on the **Pantry** and **Shopping list**
pages, so that the house has one pantry whether somebody is planning a burn or a Tuesday.
Hearts, ingredients, headcount and allergies stay here; things, rooms, counts, lists and
ticks are Grotti's. [food.md](./food.md) says how each of them works on the pages.

[← back to the README](../README.md)

![The shopping list of a burn, on a wide screen and on a phone](./images/grotti-shopping.png)

## Connecting it

1. In Grotti, be somebody who runs the household that keeps the pantry. Only they can add
   rooms, and the move adds the rooms Grotti does not have.
2. Here, as an admin: ⚙️ → **Grotti**, type its address and press **Connect**.
3. Grotti asks what this app may do. It needs the lists, the pantry and acting for people
   without an account. Either share every list, or the ones a burn is to use; a list made
   from here is shared by itself.
4. Choose which household keeps the pantry. Every member here will see all of it, and
   everything on the lists that burns use. Then say what happens to a thing that is in both
   pantries. **If the pantry has been copied to Grotti already, choose to keep the rooms and
   amounts that Grotti has.** Then the move starts, and the page says how far it has come.
5. Choose a shopping list for each burn, or make a new one. Two burns can share a list.

**Nobody else needs an account in Grotti.** What a member counts, ticks or clears is sent
with their name, and Grotti shows it as theirs, through this app.

![Choosing the household and what to keep](./images/grotti-choose.png)
![Connecting and choosing a list](./images/grotti-admin.png)

The address has to be `https`, apart from `localhost`. Behind a proxy, set `PUBLIC_ORIGIN`
or `TRUST_PROXY` as [configuration.md](./configuration.md) says, since Grotti sends the
admin back to the address this app believes it has.

## Without it, the pantry is hidden

Until Grotti is connected and the pantry has moved, the Pantry and Shopping list pages and the
links to them are hidden. The Meals page keeps the hearts and the ingredients of a sitting,
since they are kept here either way. One flag decides, `shows_pantry` on
`GET /api/installation`, from `showsPantry` in `grotti/setting.ts`.

**There is no pantry to fall back on here.** Until then, counting, saying where a thing is, adding,
changing or taking off a thing, and asking for more of it are refused with 503 `grotti_stopped`,
and change nothing. Taking back that more is needed is allowed.

When a connection has ended, or Grotti cannot be reached, only what Grotti keeps is refused. The
kind, the unit and the allergies of a thing are saved, since they are kept here only, and so is
**Need more**, which goes on the list when the connection works again.

**Nothing that is stored is deleted.** Hearts, ingredients and allergy tags point at the things
that are stored here, and connecting links each of those to the thing it is in Grotti.

A new installation starts without things and rooms. Two early migrations put those of one house
in every new database, and the migration `own_pantry_gone` takes them out again where nobody has
an account, which is a database that is being created. Where somebody has one, everything stays.

## Moving

The move sends rooms, things, notes, spots and counts, and links each row here with the
thing it became. It adds what Grotti lacks and never removes anything there. The one thing it
replaces is a count that is older than the one here.

- A thing or a room with the same name in Grotti becomes the same one, also when the name is
  one of a thing's other names there. Where both had a note or a spot, Grotti's is kept.
- Where two things here become one, the hearts, the allergy tags and the ingredients of both
  point at the one that is left. An amount is turned into its unit. Where it cannot be, such as
  packets into kilos, the ingredient keeps its own unit, so neither the amount nor the allergy
  warning is lost.
- **Keep the rooms and amounts that Grotti has** is for a pantry that somebody has copied there
  by hand, perhaps with other rooms (`grotti/adopting.ts`). Things with the same name take the
  rooms, spots and counts they have in Grotti. Only this is taken from here for such a thing:
  its count, where Grotti has none or has a single, older one; its note, where Grotti has none;
  its spot, where the room is the same and Grotti has none; and its rooms, where Grotti has no
  room for it. A room here that nothing is in after that is not added there, and a withdrawn
  thing that was in it no longer has a room. A thing that Grotti only has the name of, or not at
  all, is moved as it is. One that was given another name in the copy is added as a new thing,
  unless its name here has the other one in parentheses: "Cumin (spiskummin)" is the thing that
  Grotti calls Cumin and also Spiskummin. Grotti has to know every one of the names, since "Milk
  (oat)" is not the same food as Milk.
- **Add the rooms and amounts from here** is for two pantries that are both real. What stands
  here is added beside what Grotti has, unless the count there is newer in the same room.
- **If the wrong answer was given**, let the move finish and disconnect. Remove the rooms in
  Grotti that were added, and say there that what then stands without a room is out. Connect
  again and choose to keep what Grotti has. A thing that has been moved before then gets the
  rooms, spots, counts and note it has in Grotti. Remove things that were added only after that,
  since a thing that is still here is added again. If the move is cut off and disconnected
  instead, a thing that was in several rooms can lose those that had not been sent. With the
  other answer, the rooms here are added again, and so is a note that has been emptied there.
- A count that is older than somebody having said “not counted” in Grotti is dated just after
  that, since Grotti would otherwise leave it out.
- A count keeps who made it and when. It is only sent where it is newer than everything
  Grotti knows about that thing in that room: a count, something put in, something used up. So
  connecting again never adds an amount to itself. A count that was made for a thing in several
  rooms goes to the first of them, since Grotti counts each room.
- Several amounts that make no single one, such as 2 packets and 500 g, cannot be sent as a
  count. Where Grotti has nothing for that room it is told that there is some.
- Ids are ours, so a move that was cut off can be started again and ends the same.
- Ingredients, hearts and allergy tags point at rows here and are not touched.
- A thing that came from Grotti is marked **New from Grotti** until an admin has said its
  kind, its unit and what it contains. An allergy warning cannot be given for a thing nobody
  has tagged, and no page may look as if it had been: the ingredients of a sitting and the shopping
  list say so beside it too.
- A move that was cut off goes on by itself, tried again every minute, unless the connection
  has stopped.
- Two things here that are one in Grotti become one count there, the latest of them.
- Which count is newer is decided by when each was made, so the clocks of the two servers have
  to agree.

### When Grotti is put back to an older copy

It is noticed when its change number is lower than the highest one seen here. When the whole
pantry is read, as after connecting again, it is also noticed when a thing that is linked here
is older there than here, or unknown there. A copy that has had more changes than were ever
seen here before this app asks again is not noticed otherwise. Then nothing here is removed,
and the pantry moves again by itself, which hides the pages for as long as that takes. Newer
counts, what the burns need and **Need more** are sent again. Names and spots follow
the older copy, notes only where it has one, and what was removed in Grotti after that copy was made comes back. A room
that was removed in Grotti after the copy was made can be counted twice, and what was taken out of
a room with ✕ can be back in it, so look at those.

## A copy is kept here

![The pantry, while counting and as an overview](./images/grotti-pantry.png)

Grotti's pantry is copied into `pantry_item` and `pantry_place`, for three reasons: an
ingredient needs a row to point at, a page has to open while Grotti is down, and
disconnecting must not empty the pantry. The copy is read again when a page asks for it,
and every minute, through Grotti's `get_changes`.

**A write goes to Grotti first**, and the copy only takes what Grotti answers. While it
cannot be reached a count or a tick is refused and says so, rather than being kept here and
lost later. When no answer comes, the page says that it may not have been saved. A page waits a
few seconds for Grotti at most, and half a second when it was out of reach already, then shows
the copy and says from when it is.

A tick is sent with the change number of the copy it was made on, so Grotti knows what that
person had seen.

What is in the cart is put away one thing at a time, or everything at once with **Put everything
away…**. Both send a list to the same route, and all of it goes to Grotti in one request. A thing
that is no longer on the list is left out and the page names it, and the others are put away. When
the copy here does not have one of the rooms, nothing is sent, and the page is read again. A room
that was removed in Grotti a moment ago can still be in the copy. Then all of it is sent, and Grotti
counts that thing without a room.

**A thing that stays on the list after it was put away is not counted twice.** Grotti keeps it there,
ticked and already counted, when somebody else changed it after the change number that the putting
away was sent with. `put_away` on a `ShoppingItem` says who did it and when, from the item's
`removals`. The page says so too, leaves it unticked and without an amount, and offers to take it off
the list. In a form that is open it is unticked as soon as the page knows, also when the first answer
was lost. A tick that is later than the putting away means that more was bought, as it does in Grotti,
so then `put_away` is left out and the thing is put away as any other. What somebody ticks while the
form is open starts unticked.

Rooms are added, renamed and put in order in Grotti, since a room may hold things that have
nothing to do with a burn. ⚙️ → **Grotti** has a link to them. Writing where a thing lives, and
taking it out of a room, works here.

- **Writing a spot also confirms the count** of the thing in that room, in the name of
  whoever wrote it. Grotti takes a spot only together with a count, so the count is read right
  before, and nothing is written when it cannot be.
- A thing with several amounts that do not add up, such as 500 g and 2 packets, has to be
  counted before its spot can be written, since a count has one amount.
- **Changing room in the form of a thing** takes its count along (`move_stock`), to the first of the
  new rooms when it gets several, or else to the first room it stays in that nobody has counted.
  What was counted without a room goes to the first room the thing gets, so that it is not counted
  twice. The count is moved first and the box written afterwards, so where a change stops halfway,
  the count is in one room, and saving again finishes it. Only several amounts that have no sum are
  moved last, since a box cannot be written beside them.
- **✕ on a thing in a room** says it is out there. Grotti has no way to say that a thing no
  longer belongs in a room. A thing that is out everywhere and has no spot is shown as out,
  without a room.
- **Saving the form of a thing** sends only what was changed, so that it does not undo what
  somebody else has done meanwhile. For a thing that is **New from Grotti** the kind, the unit
  and the allergies are always sent, since saving them is what says they are right.
- **Changing the unit of a thing** turns the amounts that sittings ask for into the new one, so
  1.2 kg becomes 1200 g. A line whose amount cannot be turned keeps the unit it was written in.
- **Promoting something written on sittings** that Grotti has already, in another unit, turns
  the amounts into that unit. Where they cannot be, the lines are left as they are.

## What a burn needs

Everything the sittings and the hearts of a burn ask for is sent as one set, `replace_needs`,
each time something here has changed. Grotti puts it on the list beside what people have
added by hand, takes away what is at home, and remembers what has been bought. So changing a
sitting changes the list, and a thing that is bought and cleared stays away when the set is
sent again.

- The key of a need is made of the ids of the sitting and the line, never of its date: a
  sitting that is moved is not bought for twice.
- Sittings that are over and burns that have ended are left out.
- **Buying for** is saved on the burn, since the amounts that are sent depend on it. Everyone
  at the burn sees the same number.
- **Need more** becomes an item on the list of the burn that ends first, as something added
  by hand. What is at home does not hide it, because somebody looked at the shelf and asked
  anyway. Taking it off or buying it in Grotti clears it here, within a minute. When the burn
  ends first, it moves to the next one, unless it is in the cart. Taking the flag away here
  takes the item off, but while a sitting needs the same thing Grotti has no way to take away
  only that part, so it says "added by" until the sitting no longer needs it.
- **Another list for a burn** starts afresh: Grotti remembers what was bought per list, so what
  was bought on the old one is asked for again.
- Amounts are sent as they are, to three decimals and never as nothing. The pages here round them up as [food.md](./food.md) says, so
  Grotti can say 1.23 kg where the page says 1.3 kg.
- Where two burns share a list, what is wanted is said with the name of the burn.
- When Grotti refuses the set, ⚙️ → Grotti says so beside the burn, and the log has the code.

## What leaves this app

Things, their notes, rooms and spots, and counts; the day, the name and the food of a sitting
and what it takes; the name of a burn where two share a list; how many want a thing; and the
name of whoever counts, ticks, asks for more or puts something away, with the id of their
account here, which is how Grotti tells two people of the same name apart. **Never** who hearted what, who is coming, who cooks, or what anybody cannot eat.

## When it stops

If the connection is ended in Grotti, a right it needs is taken away, or whoever made it
leaves the household, the pages say so and keep showing the copy. An admin connects again under ⚙️ → Grotti, and the lists stay
chosen where it is the same household.

**Every admin gets one notification** when the connection stops, and one for a list that is gone
or no longer shared, with the names of the burns ahead that use it. Nothing is sent for the list
of a burn that has ended, or while Grotti only cannot be reached, since a server that restarts is
not news. It is sent within a minute of being noticed. A connection that has been ended is noticed
within a minute as well, a right that has been taken away the next time it is needed, and a list
that is gone when something is sent to it or it is read. The list of a burn ahead is read at least
once an hour, also when nobody has opened it. One that is gone is asked for as often, so it is used
again within an hour of being shared again.

What has been told is remembered in `grotti_setting.trouble_told_at` and
`grotti_list.gone_told_at`, so that a restart does not repeat it. They are written just before the
notifications are, and closing waits a few seconds for those, so only a server that is cut off
between the two leaves something untold. No bell waits for a push service.
The first is emptied by connecting again and the second when the list can be read again, or is chosen
again, so the next time is told too, and a list that is still gone after connecting again is not told twice.

A copy of the database that is started somewhere else can also stop the connection.
[deploying.md](./deploying.md#starting-a-copy) has what to do before that.

**Disconnect Grotti** hides the pages and keeps the copy, with the counts as they were last
read. The list and what was on it stay in Grotti. When Grotti cannot be told, the page says so,
and the connection has to be ended there too. Connecting to the same address again goes on as
the same app in Grotti. If it could not be told, or was put back to an older copy, an
old connection can be left there to end by hand. It does not ask for anything twice.

## In the code

`grotti/http.ts` is the only module that opens a socket to Grotti. It takes no redirect, 15
seconds and 20 MB at most, and is injected at `createApp`. The tokens are in `grotti_setting`
and never leave the process: no answer and no log line carries them, and the address Grotti
sends the admin back to is logged without its query. The refresh token changes each time it
is used, so renewals wait for each other. The move, reading the pantry and the lists, and
sending what is needed go through one queue, so that they never cross. What a member does, such
as a count or a tick, is sent at once beside it, and Grotti's change numbers keep an older
reading from undoing it here.
