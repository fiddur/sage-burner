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
4. Where there is more than one household, choose which one keeps the pantry. The move
   starts, and the page says how far it has come.
5. Choose a shopping list for each burn, or make a new one. Two burns can share a list.

**Nobody else needs an account in Grotti.** What a member counts, ticks or clears is sent
with their name, and Grotti shows it as theirs, through this app.

![Connecting and choosing a list](./images/grotti-admin.png)

The address has to be `https`, apart from `localhost`. Behind a proxy, set `PUBLIC_ORIGIN`
or `TRUST_PROXY` as [configuration.md](./configuration.md) says, since Grotti sends the
admin back to the address this app believes it has.

## Without it, the pantry is hidden

Until Grotti is connected and the pantry has moved, the Pantry and Shopping list pages, the
links to them, the hearts on the Meals page and Pantry places are hidden. **Nothing is
deleted.** What the house had counted before is in the database, is still what ingredients
point at, and is what the move sends. Every route goes on working on it.

One flag decides, `shows_pantry` on `GET /api/installation`, from `showsPantry` in
`grotti/setting.ts`. Answering `true` there brings back the pantry as it was before there
was a Grotti, with its own shopping list, which is also what a burn with no list chosen
shows.

## Moving

The move sends rooms, things, notes, spots and counts, and links each row here with the
thing it became. It adds; it never removes or replaces.

- A thing or a room with the same name in Grotti becomes the same one. Where both had a
  note, Grotti's is kept.
- A count keeps who made it and when, so a newer one in Grotti wins. A count that was made
  for a thing in several rooms goes to the first of them, since Grotti counts each room.
- Ids are ours, so a move that was cut off can be started again and ends the same.
- Ingredients, hearts and allergy tags point at rows here and are not touched.
- A thing that came from Grotti is marked **New from Grotti** until an admin has said its
  kind, its unit and what it contains. An allergy warning cannot be given for a thing nobody
  has tagged, and the page must not look as if it had been.

## A copy is kept here

![The pantry, while counting and as an overview](./images/grotti-pantry.png)

Grotti's pantry is copied into `pantry_item` and `pantry_place`, for three reasons: an
ingredient needs a row to point at, a page has to open while Grotti is down, and
disconnecting must not empty the pantry. The copy is read again when a page asks for it,
and every minute, through Grotti's `get_changes`.

**A write goes to Grotti first**, and the copy only takes what Grotti answers. While it
cannot be reached a count or a tick is refused and says so, rather than being kept here and
lost later. A page waits a few seconds for it at most, then shows the copy and says from when
it is.

Rooms are added, renamed and ordered in Grotti, since a room may hold things that have
nothing to do with a burn. Writing where a thing lives, and taking it out of a room, works
here as before.

- **Writing a spot also confirms the count** of the thing in that room, in the name of
  whoever wrote it. Grotti takes a spot only together with a count.
- **✕ on a thing in a room** says it is out there. Grotti has no way to say that a thing no
  longer belongs in a room.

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
  anyway. Taking it off or buying it in Grotti clears it here.
- What was ticked off here before a list was chosen is not asked for. The page names it.

## What leaves this app

Things, rooms and counts; the day, the name and the food of a sitting and what it takes; how
many want a thing; and the name of whoever counts, ticks, asks for more or puts something
away. **Never** who hearted what, who is coming, who cooks, or what anybody cannot eat.

## When it stops

If the connection is ended in Grotti, or whoever made it leaves the household, the pages say
so and keep showing the copy. An admin connects again under ⚙️ → Grotti, and the lists stay
chosen where it is the same household.

**Disconnect Grotti** hides the pages and keeps the copy, with the counts as they were last
read. The list and what was on it stay in Grotti.

## In the code

`grotti/http.ts` is the only module that opens a socket to Grotti. It takes no redirect, 15
seconds and 20 MB at most, and is injected at `createApp`. The tokens are in `grotti_setting`
and never leave the process: no answer and no log line carries them, and the address Grotti
sends the admin back to is logged without its query. The refresh token changes each time it
is used, so renewals wait for each other. Everything that talks to Grotti goes through one
queue, so that a move, a reading and a sending never cross.
