import type { FastifyReply } from 'fastify'

import { errorResponse } from '@sage-burner/shared'

import type { Refusal } from './api.ts'

import { sendError } from '../http.ts'

export const COUNT_FIRST = 'count_first'

export const sendRefusal = (reply: FastifyReply, refusal: Refusal) => {
  if (refusal.why !== 'refused') {
    return reply
      .code(503)
      .send(errorResponse(refusal.why === 'stopped' ? 'grotti_stopped' : 'grotti_unreachable'))
  }

  return refusal.status === 404 || refusal.status === 410
    ? sendError(reply, 404)
    : sendError(reply, 409, refusal.code === COUNT_FIRST ? COUNT_FIRST : 'grotti_refused')
}
