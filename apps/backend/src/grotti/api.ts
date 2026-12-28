import type { z } from 'zod'

import type {
  GrottiChanges,
  GrottiHousehold,
  GrottiList,
  GrottiMe,
  GrottiPantry,
  GrottiThing,
  GrottiWritten,
} from './answers.ts'

import {
  changesAnswer,
  doneAnswer,
  householdAnswer,
  householdsAnswer,
  listAnswer,
  listsAnswer,
  meAnswer,
  pantryAnswer,
  thingDetailAnswer,
  writtenAnswer,
} from './answers.ts'

export type Method = 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT'

export type Refusal =
  | { ok: false; why: 'refused'; status: number; code: string }
  | { ok: false; why: 'stopped' | 'unreachable' }

export type Answer<T> = Refusal | { ok: true; value: T }

export interface Asking {
  method: Method
  path: string
  body?: unknown
}

export type Ask = (asking: Asking) => Promise<Answer<unknown>>

export interface ActingFor {
  id: string
  name: string
}

export interface Stamp {
  id: string
  made_at: string
  seen: number
}

export interface Counting {
  place_id: string | null
  level: 'not_counted' | 'out' | 'plenty' | 'some'
  amount?: number
  unit?: string
  spot?: string
}

export interface Need {
  key: string
  name: string
  thing_id?: string
  amount?: number
  unit?: string
  label?: string
}

export interface NewThing {
  id: string
  name: string
  note?: string
}

export interface PuttingAway {
  item_id: string
  place_id?: string
  amount?: number
  unit?: string
}

export interface GrottiApi {
  me: () => Promise<Answer<GrottiMe>>
  households: () => Promise<Answer<z.output<typeof householdsAnswer>['households']>>
  household: (id: string) => Promise<Answer<GrottiHousehold>>
  addPlace: (household: string, name: string) => Promise<Answer<GrottiHousehold>>
  pantry: (household: string) => Promise<Answer<GrottiPantry>>
  thing: (id: string) => Promise<Answer<GrottiThing>>
  changes: (after: number) => Promise<Answer<GrottiChanges>>
  addThings: (household: string, things: NewThing[], by?: ActingFor) => Promise<Answer<GrottiWritten>>
  updateThing: (
    thing: string,
    fields: { name?: string; note?: string },
    by?: ActingFor,
  ) => Promise<Answer<GrottiWritten>>
  removeThing: (thing: string, by: ActingFor) => Promise<Answer<GrottiWritten>>
  restoreThing: (thing: string, by: ActingFor) => Promise<Answer<GrottiWritten>>
  setStock: (
    thing: string,
    counting: Counting,
    by?: ActingFor,
    stamp?: Stamp,
  ) => Promise<Answer<GrottiWritten>>
  moveStock: (
    thing: string,
    places: { from_place_id: string | null; to_place_id: string | null },
    by: ActingFor,
  ) => Promise<Answer<GrottiWritten>>
  lists: (household: string) => Promise<Answer<{ id: string; name: string }[]>>
  createList: (household: string, name: string) => Promise<Answer<GrottiList>>
  list: (id: string) => Promise<Answer<GrottiList>>
  replaceNeeds: (list: string, needs: Need[]) => Promise<Answer<true>>
  addItem: (
    list: string,
    item: { id: string; name: string; thing_id?: string },
    by: ActingFor,
    stamp: Stamp,
  ) => Promise<Answer<true>>
  removeItem: (list: string, item: string, by: ActingFor) => Promise<Answer<true>>
  tick: (list: string, item: string, by: ActingFor, stamp: Stamp) => Promise<Answer<true>>
  untick: (list: string, item: string, by: ActingFor, stamp: Stamp) => Promise<Answer<true>>
  clear: (list: string, items: string[], by: ActingFor, stamp: Stamp) => Promise<Answer<true>>
  putAway: (list: string, putting: PuttingAway, by: ActingFor, stamp: Stamp) => Promise<Answer<GrottiWritten>>
}

export const mapped = <T, U>(answer: Answer<T>, change: (value: T) => U): Answer<U> =>
  answer.ok ? { ok: true, value: change(answer.value) } : answer

const UNREADABLE: Refusal = { ok: false, why: 'unreachable' }

export const createGrottiApi = (ask: Ask): GrottiApi => {
  const read = async <Schema extends z.ZodType>(
    schema: Schema,
    asking: Asking,
  ): Promise<Answer<z.output<Schema>>> => {
    const answer = await ask(asking)
    if (!answer.ok) return answer

    const parsed = schema.safeParse(answer.value)

    return parsed.success ? { ok: true, value: parsed.data } : UNREADABLE
  }

  const household = (id: string) => `/api/households/${encodeURIComponent(id)}`
  const thing = (id: string) => `/api/things/${encodeURIComponent(id)}`
  const list = (id: string) => `/api/lists/${encodeURIComponent(id)}`
  const item = (on: string, id: string) => `${list(on)}/items/${encodeURIComponent(id)}`

  return {
    me: () => read(meAnswer, { method: 'GET', path: '/api/me' }),
    households: async () =>
      mapped(
        await read(householdsAnswer, { method: 'GET', path: '/api/households' }),
        (all) => all.households,
      ),
    household: (id) => read(householdAnswer, { method: 'GET', path: household(id) }),
    addPlace: (id, name) =>
      read(householdAnswer, { method: 'POST', path: `${household(id)}/places`, body: { name } }),
    pantry: (id) => read(pantryAnswer, { method: 'GET', path: `${household(id)}/pantry` }),
    thing: async (id) =>
      mapped(await read(thingDetailAnswer, { method: 'GET', path: thing(id) }), (detail) => detail.thing),
    changes: (after) => read(changesAnswer, { method: 'GET', path: `/api/changes?after=${after}` }),
    addThings: (id, things, acting_for) =>
      read(writtenAnswer, {
        method: 'POST',
        path: `${household(id)}/things`,
        body: { things, acting_for },
      }),
    updateThing: (id, fields, acting_for) =>
      read(writtenAnswer, { method: 'PATCH', path: thing(id), body: { ...fields, acting_for } }),
    removeThing: (id, acting_for) =>
      read(writtenAnswer, { method: 'POST', path: `${thing(id)}/remove`, body: { acting_for } }),
    restoreThing: (id, acting_for) =>
      read(writtenAnswer, { method: 'POST', path: `${thing(id)}/restore`, body: { acting_for } }),
    setStock: (id, counting, acting_for, change) =>
      read(writtenAnswer, {
        method: 'PUT',
        path: `${thing(id)}/stock`,
        body: { ...counting, acting_for, change },
      }),
    moveStock: (id, places, acting_for) =>
      read(writtenAnswer, { method: 'POST', path: `${thing(id)}/move`, body: { ...places, acting_for } }),
    lists: async (id) =>
      mapped(
        await read(listsAnswer, { method: 'GET', path: `/api/lists?household_id=${encodeURIComponent(id)}` }),
        (all) => all.lists,
      ),
    createList: (household_id, name) =>
      read(listAnswer, { method: 'POST', path: '/api/lists', body: { name, household_id } }),
    list: (id) => read(listAnswer, { method: 'GET', path: list(id) }),
    replaceNeeds: (id, needs) =>
      read(doneAnswer, { method: 'PUT', path: `${list(id)}/needs`, body: { needs } }),
    addItem: (id, one, acting_for, change) =>
      read(doneAnswer, {
        method: 'POST',
        path: `${list(id)}/items`,
        body: { items: [one], acting_for, change },
      }),
    removeItem: (on, id, acting_for) =>
      read(doneAnswer, { method: 'POST', path: `${item(on, id)}/remove`, body: { acting_for } }),
    tick: (on, id, acting_for, change) =>
      read(doneAnswer, { method: 'POST', path: `${item(on, id)}/tick`, body: { acting_for, change } }),
    untick: (on, id, acting_for, change) =>
      read(doneAnswer, { method: 'POST', path: `${item(on, id)}/untick`, body: { acting_for, change } }),
    clear: (id, item_ids, acting_for, change) =>
      read(doneAnswer, { method: 'POST', path: `${list(id)}/clear`, body: { item_ids, acting_for, change } }),
    putAway: (id, putting, acting_for, change) =>
      read(writtenAnswer, {
        method: 'POST',
        path: `${list(id)}/put-away`,
        body: { items: [putting], acting_for, change },
      }),
  }
}
