import { MOST_IN_GROTTI } from '@sage-burner/shared'

import type { ActingFor, Ask, Asking, Refusal, Stamp } from './api.ts'

interface FakeStock {
  place_id: string | null
  level: string
  amounts: { amount: number; unit: string | null }[]
  counted_by: { name: string } | null
  counted_at: string | null
  added: { by: { name: string }; at: string; amount: number | null; unit: string | null }[]
  used_up: { by: { name: string }; at: string } | null
  spot: string
  spot_at: string | null
}

interface FakeThing {
  id: string
  household_id: string
  seq: number
  name: string
  other_names: string[]
  note: string
  stock: FakeStock[]
  also_ids: string[]
  removed: object | null
}

interface FakePart {
  key?: string
  kind: 'added' | 'need'
  by: { name: string }
  label: string | null
  amount: number | null
  unit: string | null
}

interface FakeItem {
  id: string
  list_id: string
  name: string
  thing_id: string | null
  parts: FakePart[]
  total: { amount: number; unit: string | null }[]
  to_buy: { amount: number; unit: string | null }[]
  bought: { by: { name: string }; amount: number | null; unit: string | null }[]
  enough: boolean
  ticks: { by: { name: string }; at: string }[]
  comments: unknown[]
  kept: { removal: FakeRemoval; because: unknown[] } | null
  removed: object | null
  removals: FakeRemoval[]
  touched: number
  also_ids: string[]
}

interface FakeRemoval {
  did: 'cleared' | 'needs' | 'put_away' | 'removed'
  by: { name: string }
  at: string
  seq: number
}

interface Sent {
  name?: string
  room?: string
  note?: string
  things?: { id: string; name: string; note?: string }[]
  place_id?: string | null
  from_place_id?: string | null
  to_place_id?: string | null
  level?: string
  amount?: number
  unit?: string
  spot?: string
  acting_for?: ActingFor
  change?: Stamp
  needs?: { key: string; name: string; thing_id?: string; amount?: number; unit?: string; label?: string }[]
  items?: {
    id?: string
    item_id?: string
    name?: string
    thing_id?: string
    place_id?: string
    amount?: number
    unit?: string
  }[]
  item_ids?: string[]
}

const ORGANISER = 'Organiser'

const refused = (status: number, code: string): Refusal => ({ ok: false, why: 'refused', status, code })

const isTooMuch = ({ amount = 0, acting_for }: Sent): boolean =>
  amount > MOST_IN_GROTTI || (acting_for?.id ?? '').length > 200

export const createFakeGrotti = ({
  at = '2026-09-18T12:00:00.000Z',
  role = 'runs',
  rights = ['lists:write', 'pantry:write', 'people:act', 'households:write'],
} = {}) => {
  const asked: Asking[] = []
  const places: { id: string; name: string; room: string }[] = []
  const things: FakeThing[] = []
  const lists: { id: string; name: string; gone?: boolean }[] = []
  const items: FakeItem[] = []
  const log: { seq: number; kind: string; thing_id: string | null }[] = []
  const stamps = new Set<string>()
  let seq = 0
  let made = 0
  let down: Refusal | undefined
  let silent: { method: string; path: RegExp; isDone: boolean } | undefined
  let started_over = 0

  const nextId = (what: string) => `${what}-${(made += 1)}`

  const note = (kind: string, thing_id: string | null = null) => {
    seq += 1
    log.push({ seq, kind, thing_id })

    return seq
  }

  const who = (sent: Sent) => ({ name: sent.acting_for?.name ?? ORGANISER })

  const household = () => ({ id: 'house', name: 'The house', role, places })

  const written = (...changed: FakeThing[]) => ({
    changes: changed.map((thing) => ({ kind: 'thing', thing })),
    seen: seq,
  })

  const touched = (thing: FakeThing) => {
    thing.seq = note('thing', thing.id)

    return thing
  }

  const thingOf = (id: string) => things.find((one) => one.id === id || one.also_ids.includes(id))

  const key = (name: string) => name.trim().toLowerCase()

  const thingNamed = (name: string) =>
    things.find((one) => one.removed === null && [one.name, ...one.other_names].map(key).includes(key(name)))

  const addThing = ({ id, name, note: said = '' }: { id: string; name: string; note?: string }) => {
    const there = thingOf(id) ?? thingNamed(name)
    if (there !== undefined) {
      if (there.id !== id && !there.also_ids.includes(id)) there.also_ids.push(id)

      return touched(there)
    }

    const thing: FakeThing = {
      id,
      household_id: 'house',
      seq: 0,
      name,
      other_names: [],
      note: said,
      stock: [],
      also_ids: [],
      removed: null,
    }
    things.push(thing)

    return touched(thing)
  }

  const rowIn = (thing: FakeThing, place_id: string | null): FakeStock => {
    const held = thing.stock.find((one) => one.place_id === place_id)
    const stock: FakeStock = held ?? {
      place_id,
      level: 'not_counted',
      amounts: [],
      counted_by: null,
      counted_at: null,
      added: [],
      used_up: null,
      spot: '',
      spot_at: null,
    }
    if (held === undefined) thing.stock.push(stock)

    return stock
  }

  const isReplayed = (change: Stamp | undefined): boolean => {
    if (change === undefined) return false
    const was_there = stamps.has(change.id)
    stamps.add(change.id)

    return was_there
  }

  const laterThan = (made_at: string, isStamped: boolean) => (than: string | null) =>
    than === null || (isStamped ? than < made_at : than <= made_at)

  const count = (thing: FakeThing, sent: Sent) => {
    const { change } = sent
    if (isReplayed(change)) return thing

    const stock = rowIn(thing, sent.place_id ?? null)
    const made_at = change?.made_at ?? at
    const isLater = laterThan(made_at, change !== undefined)

    if (sent.spot !== undefined && isLater(stock.spot_at)) {
      stock.spot = sent.spot
      stock.spot_at = made_at
    }
    if (stock.used_up !== null && !isLater(stock.used_up.at)) return touched(thing)

    if (isLater(stock.counted_at)) {
      const later = stock.added.filter((one) => one.at > made_at)
      const { level = 'some', amount, unit = null } = sent
      stock.level = later.length > 0 ? 'some' : level
      stock.amounts = [{ amount, unit }, ...later].flatMap((one) =>
        typeof one.amount === 'number' ? [{ amount: one.amount, unit: one.unit }] : [],
      )
      stock.counted_by = who(sent)
      stock.counted_at = made_at
      stock.added = later
      stock.used_up = null
    }

    return touched(thing)
  }

  const putIn = (
    thing: FakeThing,
    place_id: string | null,
    amount: number | null,
    unit: string | null,
    made_at = at,
    by = { name: ORGANISER },
  ) => {
    const stock = rowIn(thing, place_id)
    const same = stock.amounts.find((one) => one.unit === unit)
    stock.level = 'some'
    if (same !== undefined) same.amount += amount ?? 0
    else if (amount !== null) stock.amounts.push({ amount, unit })
    stock.added.push({ by, at: made_at, amount, unit })

    return touched(thing)
  }

  const move = (thing: FakeThing, sent: Sent) => {
    const from = rowIn(thing, sent.from_place_id ?? null)
    const to_place_id = sent.to_place_id ?? null
    const { level, amounts } = from
    const by = who(sent)
    Object.assign(from, {
      level: 'out',
      amounts: [],
      counted_by: by,
      counted_at: at,
      added: [],
      used_up: null,
    })

    if (level === 'plenty') {
      Object.assign(rowIn(thing, to_place_id), { level, amounts: [], counted_by: by, counted_at: at })
    }
    if (level === 'some') {
      const moved = amounts.length === 0 ? [{ amount: null, unit: null }] : amounts
      for (const { amount, unit } of moved) putIn(thing, to_place_id, amount, unit, at, by)
    }

    return touched(thing)
  }

  const useUp = (thing: FakeThing, place_id: string | null, made_at = at) => {
    const stock = rowIn(thing, place_id)
    stock.level = 'out'
    stock.amounts = []
    stock.used_up = { by: { name: ORGANISER }, at: made_at }

    return touched(thing)
  }

  const blank = (list_id: string, id: string, name: string, thing_id: string | null): FakeItem => ({
    id,
    list_id,
    name,
    thing_id,
    parts: [],
    total: [],
    to_buy: [],
    bought: [],
    enough: false,
    ticks: [],
    comments: [],
    kept: null,
    removed: null,
    removals: [],
    touched: 0,
    also_ids: [],
  })

  const seenIn = ({ change }: Sent) => change?.seen ?? Infinity

  const touchItem = (item: FakeItem, sent: Sent) => {
    item.touched = note('item')
    item.removals = item.removals.filter((removal) => removal.seq > seenIn(sent))
    if (item.removals.length === 0) item.kept = null
  }

  const removeItem = (item: FakeItem, did: FakeRemoval['did'], sent: Sent) => {
    const removal = { did, by: who(sent), at, seq: note('item') }
    item.removals = [...item.removals.filter(({ seq: was }) => was > seenIn(sent)), removal]
    if (item.touched > seenIn(sent)) item.kept = { removal, because: [] }
    else Object.assign(item, { kept: null, removed: removal })
  }

  const onList = (list_id: string, name: string, thing_id: string | null) =>
    items.find(
      (one) =>
        one.list_id === list_id &&
        one.removed === null &&
        (thing_id === null ? key(one.name) === key(name) : one.thing_id === thing_id),
    )

  const partOf = ({ key: said, label, amount, unit }: NonNullable<Sent['needs']>[number]): FakePart => ({
    key: said,
    kind: 'need',
    by: { name: 'Sage Burner' },
    label: label ?? null,
    amount: amount ?? null,
    unit: unit ?? null,
  })

  const replaceNeeds = (list_id: string, needs: NonNullable<Sent['needs']>) => {
    const keys = needs.map((need) => need.key)
    if (new Set(keys).size !== keys.length) return refused(400, 'bad_request')

    for (const item of items.filter((one) => one.list_id === list_id)) {
      item.parts = item.parts.filter((part) => part.kind !== 'need')
    }

    for (const need of needs) {
      const thing_id =
        (need.thing_id === undefined ? thingNamed(need.name) : thingOf(need.thing_id))?.id ?? null
      const item = onList(list_id, need.name, thing_id) ?? blank(list_id, nextId('item'), need.name, thing_id)
      if (!items.includes(item)) items.push(item)

      item.parts.push(partOf(need))
    }

    for (const item of items.filter((one) => one.list_id === list_id && one.parts.length === 0)) {
      if (item.ticks.length === 0 && item.removed === null) removeItem(item, 'needs', {})
    }

    for (const item of items) {
      item.total = item.parts.flatMap(({ amount, unit }) => (amount === null ? [] : [{ amount, unit }]))
      item.to_buy = item.total
    }

    return { ok: true as const, value: written() }
  }

  const listed = (id: string) => ({
    list: { id, name: lists.find((one) => one.id === id)?.name ?? '' },
    items: items.filter((one) => one.list_id === id && one.removed === null),
    seen: seq,
  })

  const ok = (value: unknown) => ({ ok: true as const, value })

  const itemIn = (id: string) =>
    items.find((one) => one.removed === null && (one.id === id || one.also_ids.includes(id)))

  const inCart = (list_id: string, ids: readonly (string | undefined)[]) =>
    items.filter(
      (one) =>
        one.list_id === list_id &&
        [one.id, ...one.also_ids].some((id) => ids.includes(id)) &&
        one.ticks.length > 0 &&
        one.removed === null,
    )

  const putAway = (list_id: string, sent: Sent) => {
    const all = inCart(
      list_id,
      (sent.items ?? []).map((one) => one.item_id),
    )
    const taken = all.filter(
      ({ removals }) => !removals.some(({ did, seq: was }) => did === 'put_away' && was > seenIn(sent)),
    )
    for (const one of all) removeItem(one, 'put_away', sent)

    return written(
      ...taken.flatMap((one) => {
        const thing = one.thing_id === null ? undefined : thingOf(one.thing_id)
        const { place_id, amount, unit } =
          sent.items?.find(({ item_id = '' }) => [one.id, ...one.also_ids].includes(item_id)) ?? {}

        return thing === undefined
          ? []
          : [putIn(thing, place_id ?? null, amount ?? null, unit ?? null, sent.change?.made_at, who(sent))]
      }),
    )
  }

  const addItems = (list_id: string, sent: Sent) => {
    if (isReplayed(sent.change)) return

    for (const { id = nextId('item'), name = '', thing_id: wanted } of sent.items ?? []) {
      const thing_id = wanted === undefined ? null : (thingOf(wanted)?.id ?? null)
      const there = onList(list_id, name, thing_id)
      const item = there ?? blank(list_id, id, name, thing_id)
      if (there === undefined) items.push(item)
      else there.also_ids.push(id)
      item.parts.push({ kind: 'added', by: who(sent), label: null, amount: null, unit: null })
    }
  }

  const changesAfter = (after: number) => ({
    changes: log
      .filter((one) => one.seq > after)
      .map(({ kind, thing_id }) => ({
        kind,
        household_id: 'house',
        thing: things.find((one) => one.id === thing_id) ?? null,
      })),
    seen: seq,
    more: false,
    start_over: after < started_over,
  })

  const onThing =
    (deed: (thing: FakeThing, sent: Sent) => FakeThing, onRemoved = false) =>
    ([id = '']: string[], sent: Sent) => {
      const thing = thingOf(id)
      if (thing === undefined) return refused(404, 'not_found')
      if (thing.removed !== null && !onRemoved) return refused(410, 'deleted')

      return ok(written(deed(thing, sent)))
    }

  const onAList =
    (deed: (list_id: string, sent: Sent) => ReturnType<typeof ok> | Refusal) =>
    ([id = '']: string[], sent: Sent) => {
      const list = lists.find((one) => one.id === id)
      if (list === undefined) return refused(404, 'not_found')

      return list.gone === true ? refused(410, 'deleted') : deed(id, sent)
    }

  const onAnItem =
    (deed: (item: FakeItem, sent: Sent) => void) =>
    ([list_id = '', id = '']: string[], sent: Sent) => {
      const item = itemIn(id)
      if (item === undefined || item.list_id !== list_id) return refused(404, 'not_found')
      deed(item, sent)

      return ok(written())
    }

  type Handler = (ids: string[], sent: Sent, query: URLSearchParams) => ReturnType<typeof ok> | Refusal

  const routes: [string, RegExp, Handler][] = [
    ['GET', /^\/api\/me$/u, () => ok({ name: ORGANISER, rights: [...rights] })],
    ['GET', /^\/api\/changes$/u, (_ids, _sent, query) => ok(changesAfter(Number(query.get('after'))))],
    ['GET', /^\/api\/households$/u, () => ok({ households: [household()] })],
    ['GET', /^\/api\/households\/house$/u, () => ok(household())],
    [
      'GET',
      /^\/api\/households\/house\/pantry$/u,
      () => ok({ places, things: things.filter((one) => one.removed === null), seen: seq }),
    ],
    [
      'POST',
      /^\/api\/households\/house\/places$/u,
      (_ids, { name = '', room = '' }) => {
        if (role !== 'runs') return refused(403, 'not_allowed')
        places.push({ id: nextId('place'), name, room })
        note('household')

        return ok(household())
      },
    ],
    [
      'POST',
      /^\/api\/households\/house\/things$/u,
      (_ids, sent) => ok(written(...(sent.things ?? []).map(addThing))),
    ],
    [
      'PATCH',
      /^\/api\/things\/([^/]+)$/u,
      onThing((thing, sent) => {
        thing.name = sent.name ?? thing.name
        thing.note = sent.note ?? thing.note

        return touched(thing)
      }),
    ],
    [
      'POST',
      /^\/api\/things\/([^/]+)\/remove$/u,
      onThing((thing) => {
        thing.removed = {}

        return touched(thing)
      }),
    ],
    [
      'POST',
      /^\/api\/things\/([^/]+)\/restore$/u,
      onThing((thing) => {
        thing.removed = null

        return touched(thing)
      }, true),
    ],
    ['PUT', /^\/api\/things\/([^/]+)\/stock$/u, onThing(count)],
    ['POST', /^\/api\/things\/([^/]+)\/move$/u, onThing(move)],
    [
      'GET',
      /^\/api\/things\/([^/]+)$/u,
      ([id = '']) => {
        const thing = thingOf(id)

        return thing === undefined ? refused(404, 'not_found') : ok({ thing, on_lists: [] })
      },
    ],
    ['GET', /^\/api\/lists$/u, () => ok({ lists: lists.filter((one) => one.gone !== true) })],
    [
      'POST',
      /^\/api\/lists$/u,
      (_ids, { name = '' }) => {
        const list = { id: nextId('list'), name }
        lists.push(list)

        return ok(listed(list.id))
      },
    ],
    ['GET', /^\/api\/lists\/([^/]+)$/u, onAList((id) => ok(listed(id)))],
    ['PUT', /^\/api\/lists\/([^/]+)\/needs$/u, onAList((id, sent) => replaceNeeds(id, sent.needs ?? []))],
    [
      'POST',
      /^\/api\/lists\/([^/]+)\/items$/u,
      onAList((id, sent) => {
        addItems(id, sent)

        return ok(written())
      }),
    ],
    [
      'POST',
      /^\/api\/lists\/([^/]+)\/clear$/u,
      onAList((id, sent) => {
        for (const one of inCart(id, sent.item_ids ?? [])) removeItem(one, 'cleared', sent)

        return ok(written())
      }),
    ],
    ['POST', /^\/api\/lists\/([^/]+)\/put-away$/u, onAList((id, sent) => ok(putAway(id, sent)))],
    [
      'POST',
      /^\/api\/lists\/([^/]+)\/items\/([^/]+)\/tick$/u,
      onAnItem((item, sent) => {
        item.ticks = [{ by: who(sent), at }]
        touchItem(item, sent)
      }),
    ],
    [
      'POST',
      /^\/api\/lists\/([^/]+)\/items\/([^/]+)\/untick$/u,
      onAnItem((item, sent) => {
        item.ticks = []
        touchItem(item, sent)
      }),
    ],
    [
      'POST',
      /^\/api\/lists\/([^/]+)\/items\/([^/]+)\/remove$/u,
      onAnItem((item, sent) => {
        removeItem(item, 'removed', sent)
      }),
    ],
  ]

  const answer = ({ method, path, body }: Asking) => {
    const [route = '', query = ''] = path.split('?')
    const sent: Sent = typeof body === 'object' && body !== null ? body : {}
    if (isTooMuch(sent)) return refused(400, 'bad_request')

    for (const [on, pattern, handler] of routes) {
      const found = on === method ? pattern.exec(route) : null
      if (found !== null) {
        return handler(found.slice(1).map(decodeURIComponent), sent, new URLSearchParams(query))
      }
    }

    return refused(404, 'not_found')
  }

  const ask: Ask = async (asking) => {
    if (down !== undefined) return down
    if (asking.method === silent?.method && silent.path.test(asking.path)) {
      if (silent.isDone) answer(asking)

      return { ok: false, why: 'unreachable' }
    }
    asked.push(asking)

    return structuredClone(answer(asking))
  }

  return {
    ask,
    asked,
    places,
    things,
    lists,
    items,
    addThing: (name: string) => addThing({ id: nextId('thing'), name }),
    addPlace: (name: string, room = '') => {
      const place = { id: nextId('place'), name, room }
      places.push(place)
      note('household')

      return place
    },
    addList: (name: string) => {
      const list = { id: nextId('list'), name }
      lists.push(list)

      return list
    },
    count: (thing: FakeThing, sent: Sent) => count(thing, sent),
    putIn,
    useUp,
    touched,
    breaks: (why: 'stopped' | 'unreachable' | undefined) => {
      down = why === undefined ? undefined : { ok: false, why }
    },
    isSilentOn: (method: string, path: RegExp, isDone = false) => {
      silent = { method, path, isDone }
    },
    forgetsChanges: () => stamps.clear(),
    startsOver: () => {
      started_over = seq + 1
      seq += 1
    },
  }
}

export type FakeGrotti = ReturnType<typeof createFakeGrotti>
