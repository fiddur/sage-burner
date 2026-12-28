import type { FastifyHelmetOptions } from '@fastify/helmet'
import type { FastifyInstance } from 'fastify'

import helmet from '@fastify/helmet'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import type { Gate } from './auth/gate.ts'
import type { GuardDeps } from './auth/guards.ts'
import type { Bound } from './auth/throttle.ts'
import type { Config } from './config.ts'
import type { Database } from './db/index.ts'
import type { GrottiHttp } from './grotti/http.ts'
import type { Grotti } from './grotti/service.ts'
import type { Send } from './mail/mail.ts'
import type { EmailQueue } from './mail/queue.ts'
import type { OAuthCalls } from './oauth/client.ts'
import type { Notifier } from './push/notify.ts'
import type { Delivery, VapidKeys } from './push/push.ts'

import { markActive } from './auth/active.ts'
import { createGate, SCRYPT_GATE } from './auth/gate.ts'
import { createGuards } from './auth/guards.ts'
import { createSessions, type Sessions } from './auth/session.ts'
import {
  APPLICATION_MESSAGES,
  createThrottle,
  LOGIN_BY_ADDRESS,
  LOGIN_BY_IP,
  REDEEM_BY_IP,
  RESET_BY_ADDRESS,
  RESET_BY_IP,
} from './auth/throttle.ts'
import { readSessionCookie, viewerFor } from './auth/viewer.ts'
import { refuseEnvelopeStrippers } from './envelope.ts'
import { clientErrorHandler, frameworkErrorHandler, registerErrorHandler } from './errors.ts'
import { applyThings } from './grotti/copy.ts'
import { httpsGrotti } from './grotti/http.ts'
import { movePantry } from './grotti/move.ts'
import { createGrotti } from './grotti/service.ts'
import { syncPantry } from './grotti/sync.ts'
import { sendError } from './http.ts'
import { requestSerializer } from './logging.ts'
import { emailChannel } from './mail/channel.ts'
import { createEmailQueue, drainWithin } from './mail/queue.ts'
import { sendWithSmtp } from './mail/smtp.ts'
import { httpsOAuth } from './oauth/client.ts'
import { notifyAdmins, recordAndPush } from './push/notify.ts'
import { DEFAULT_PUSH_CONTACT, deliverWithWebPush, generateVAPIDKeys } from './push/web-push.ts'
import { registerAdminRoutes } from './routes/admin.ts'
import { registerAllergyRoutes } from './routes/allergies.ts'
import { registerApplicationReviewRoutes } from './routes/application-review.ts'
import { registerApplicationRoutes } from './routes/applications.ts'
import { registerAttendanceRoutes } from './routes/attendance.ts'
import { cookieHeader, registerAuthRoutes } from './routes/auth.ts'
import { registerAvatarRoutes } from './routes/avatars.ts'
import { registerBannerRoutes } from './routes/banner.ts'
import { registerBringRoutes } from './routes/bring.ts'
import { registerBuildRoutes } from './routes/build.ts'
import { registerCalendarRoutes } from './routes/calendar.ts'
import { registerConnectionRoutes } from './routes/connections.ts'
import { readDocument, registerDocumentRoutes } from './routes/documents.ts'
import { registerEventOptionRoutes } from './routes/event-options.ts'
import { registerEventRoutes } from './routes/events.ts'
import { registerFaqRoutes } from './routes/faq.ts'
import { registerFeedRoutes } from './routes/feed.ts'
import { registerGrottiRoutes } from './routes/grotti.ts'
import { registerImageBodyParser } from './routes/image-body.ts'
import { registerImageRoutes } from './routes/images.ts'
import { registerInstallationRoutes } from './routes/installation.ts'
import { registerInviteRoutes } from './routes/invites.ts'
import { registerLeadRoleRoutes } from './routes/lead-roles.ts'
import { registerMailRoutes } from './routes/mail.ts'
import { registerMealAdminRoutes, registerMealRoutes } from './routes/meals.ts'
import { registerMeetingRoutes } from './routes/meetings.ts'
import { registerNotificationRoutes } from './routes/notifications.ts'
import { registerOauthAdminRoutes } from './routes/oauth-admin.ts'
import { registerOauthRoutes } from './routes/oauth.ts'
import { registerPantryPlaceRoutes } from './routes/pantry-places.ts'
import { registerPantryRoutes } from './routes/pantry.ts'
import { registerPasskeyRoutes } from './routes/passkeys.ts'
import { registerPasswordResetRoutes } from './routes/password-reset.ts'
import { registerPaymentReminderRoutes } from './routes/payment-reminder.ts'
import { registerPeopleRoutes } from './routes/people.ts'
import { registerPlaceRoutes } from './routes/places.ts'
import { registerPostRoutes } from './routes/posts.ts'
import { registerProfileRoutes } from './routes/profile.ts'
import { registerPushRoutes } from './routes/push.ts'
import { registerPwaRoutes } from './routes/pwa.ts'
import { registerQuestionRoutes } from './routes/questions.ts'
import { registerRedemptionRoutes } from './routes/redemption.ts'
import { registerRideRoutes } from './routes/rides.ts'
import { registerRosterRoutes } from './routes/roster.ts'
import { registerScheduleRoutes } from './routes/schedule.ts'
import { registerSessionRoutes } from './routes/sessions.ts'
import { registerShoppingRoutes } from './routes/shopping.ts'
import { registerSongCategoryRoutes } from './routes/song-categories.ts'
import { registerSongRoutes } from './routes/songs.ts'
import { registerSpecialBuyRoutes } from './routes/special-buys.ts'
import { registerThreadRoutes } from './routes/threads.ts'
import { registerVersionRoutes } from './routes/version.ts'
import { createShellHandler, prepareShell } from './shell.ts'

export interface AppDeps {
  db: Database
  config: Config
  now?: () => Date
  hash?: (password: string) => Promise<string>
  deliver?: Delivery
  mintKeys?: () => VapidKeys
  send?: Send
  oauth?: OAuthCalls
  grotti?: GrottiHttp
  defer?: EmailQueue['defer']
  gate?: Gate
  bounds?: {
    login?: Bound
    address?: Bound
    redeem?: Bound
    applicationMessages?: Bound
    reset?: Bound
    resetAddress?: Bound
  }
  changelog?: string
  privacy?: string
  terms?: string
  logStream?: { write: (chunk: string) => void }
}

const API_PREFIX = '/api'

const pathnameOf = (url: string) => {
  const [raw = url] = url.split('?')
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

const isApiRequest = (pathname: string) => pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`)

const looksLikeAsset = (pathname: string) => path.extname(pathname) !== ''

const assertServableWebRoot = (root: string): void => {
  const stats = statSync(root, { throwIfNoEntry: false })

  if (stats === undefined) {
    throw new Error(`WEB_ROOT does not exist: ${root}`)
  }
  if (!stats.isDirectory()) {
    throw new Error(`WEB_ROOT is not a directory: ${root}`)
  }
  if (!existsSync(path.join(root, 'index.html'))) {
    throw new Error(`WEB_ROOT has no index.html, so the app cannot be served: ${root}`)
  }
}

export const loggerOptions = (level: string) => ({
  level,
  serializers: { req: requestSerializer },
  redact: {
    paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]', 'err.headers'],
    remove: true,
  },
})

const helmetOptions = (): FastifyHelmetOptions => ({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'frame-ancestors': ["'none'"],

      'style-src': ["'self'"],
      'font-src': ["'self'"],

      'base-uri': ["'none'"],

      'img-src': ["'self'", 'data:', 'https:'],
    },
  },

  xFrameOptions: { action: 'deny' },
})

const sessionDeps = (config: Config, now: () => Date) => ({
  secret: config.session_secret,
  now,
  ttlSeconds: config.session_ttl_seconds,
})

const throttles = (bounds: NonNullable<AppDeps['bounds']>, now: () => number) => ({
  limits: {
    byIp: createThrottle({ ...(bounds.login ?? LOGIN_BY_IP), now }),
    byAddress: createThrottle({ ...(bounds.address ?? LOGIN_BY_ADDRESS), now }),
  },
  redemptions: createThrottle({ ...(bounds.redeem ?? REDEEM_BY_IP), now }),
  applicationMessages: createThrottle({ ...(bounds.applicationMessages ?? APPLICATION_MESSAGES), now }),
  resets: {
    byIp: createThrottle({ ...(bounds.reset ?? RESET_BY_IP), now }),
    byAddress: createThrottle({ ...(bounds.resetAddress ?? RESET_BY_ADDRESS), now }),
  },
})

const ADMIN_PREFIX = '/api/admin'

const registerActivityHook = (app: FastifyInstance, deps: GuardDeps & { now: () => Date }) => {
  app.addHook('onRequest', async (request) => {
    const pattern = request.routeOptions.url
    if (pattern === undefined || !pattern.startsWith(`${API_PREFIX}/`)) return
    if (readSessionCookie(request.headers.cookie) === undefined) return

    try {
      const viewer = await viewerFor(request, deps)
      if (viewer === undefined) return

      await markActive(deps.db, viewer.account_id, deps.now())
    } catch (failure: unknown) {
      request.log.warn({ err: failure }, 'recording that somebody has been here')
    }
  })
}

const registerSessionSlideHook = (app: FastifyInstance, deps: { sessions: Sessions; config: Config }) => {
  app.addHook('onSend', async (request, reply) => {
    const pattern = request.routeOptions.url
    if (pattern === undefined || !isApiRequest(pattern)) return
    if (reply.getHeader('set-cookie') !== undefined) return

    const token = readSessionCookie(request.headers.cookie)
    if (token === undefined) return

    const fresh = deps.sessions.slid(token)
    if (fresh === undefined) return

    void reply.header('set-cookie', cookieHeader(fresh, deps.config, deps.config.session_ttl_seconds))
  })
}

const startGrotti = (
  app: FastifyInstance,
  {
    db,
    now,
    notify,
    http = httpsGrotti,
  }: { db: Database; now: () => Date; notify: Notifier; http?: GrottiHttp },
): { grotti: Grotti; http: GrottiHttp } => {
  const grotti = createGrotti({
    db,
    http,
    now,
    log: (trouble, doing) => app.log.warn(trouble, doing),
    pantry: { sync: syncPantry, move: movePantry, apply: applyThings },
    notify,
  })
  app.decorate('grotti', grotti)

  app.addHook('onResponse', async (request, reply) => {
    if (request.method === 'GET' || request.method === 'HEAD' || reply.statusCode >= 400) return
    if (isApiRequest(request.routeOptions.url ?? '')) grotti.soon()
  })
  app.addHook('onClose', async () => await grotti.close())

  return { grotti, http }
}

const registerAdminPrefixGuard = (app: FastifyInstance, deps: GuardDeps) => {
  const { requireAdmin } = createGuards(deps)

  app.addHook('onRequest', async (request, reply) => {
    const pattern = request.routeOptions.url
    if (pattern === undefined) return undefined
    if (pattern !== ADMIN_PREFIX && !pattern.startsWith(`${ADMIN_PREFIX}/`)) return undefined

    return requireAdmin(request, reply)
  })
}

export const createApp = async ({
  db,
  config,
  gate: suppliedGate,
  bounds = {},
  deliver = deliverWithWebPush(DEFAULT_PUSH_CONTACT),
  mintKeys = generateVAPIDKeys,
  send = sendWithSmtp,
  oauth = httpsOAuth,
  grotti: grottiHttp,
  defer,
  hash,
  now = () => new Date(),
  logStream,
  changelog = readDocument('CHANGELOG.md'),
  privacy = readDocument('PRIVACY.md'),
  terms = readDocument('TERMS.md'),
}: AppDeps): Promise<FastifyInstance> => {
  const app = Fastify({
    logger: {
      ...loggerOptions(config.log_level),
      ...(logStream === undefined ? {} : { stream: logStream }),
    },
    trustProxy: config.trust_proxy,
    frameworkErrors: frameworkErrorHandler,
    clientErrorHandler,
  })

  await app.register(helmet, helmetOptions())

  app.removeContentTypeParser('text/plain')

  // Before any route that takes an image: Fastify throws on the second parser to claim a type.
  registerImageBodyParser(app)

  app.decorate('db', db)
  app.decorate('config', config)

  registerErrorHandler(app)
  // Before any route registers: `onRoute` only sees what comes after it.
  refuseEnvelopeStrippers(app)

  registerVersionRoutes(app, { config })
  registerDocumentRoutes(app, { changelog, privacy, terms })

  const sessions = createSessions(sessionDeps(config, now))

  const gate = suppliedGate ?? createGate(SCRYPT_GATE)

  const { limits, redemptions, applicationMessages, resets } = throttles(bounds, () => now().getTime())

  registerAdminPrefixGuard(app, { db, sessions })
  registerActivityHook(app, { db, sessions, now })
  registerSessionSlideHook(app, { sessions, config })

  const push = { db, deliver, now, mintKeys }

  const mail = { db, send }
  const byEmail = emailChannel({
    ...mail,
    ...(config.public_origin === undefined ? {} : { origin: config.public_origin }),
    log: (posted, account_id) =>
      app.log.warn({ reason: posted.reason, account_id }, 'posting a notification'),
  })

  const emails = createEmailQueue((failure: unknown) => {
    app.log.warn({ err: failure }, 'a queued notification email')
  })
  const queue = defer ?? emails.defer

  app.addHook('onClose', async () => await drainWithin(emails))

  const tellAccount = recordAndPush(
    push,
    now,
    (trouble) => {
      app.log.warn({ ...trouble }, 'notifying a member')
    },
    { post: byEmail, defer: queue },
  )

  const { grotti, http } = startGrotti(app, { db, now, notify: tellAccount, http: grottiHttp })

  registerAuthRoutes(app, { db, config, sessions, gate, limits, now })
  registerPasswordResetRoutes(app, {
    db,
    config,
    sessions,
    now,
    hash,
    gate,
    limits: resets,
    mail,
    defer: queue,
  })
  registerPasskeyRoutes(app, { db, config, sessions, now })
  registerAdminRoutes(app, { db, hash })
  registerInstallationRoutes(app, { db, sessions, config })
  registerEventRoutes(app, { db, sessions, now })
  registerEventOptionRoutes(app, { db, sessions })
  registerQuestionRoutes(app, { db })
  registerPlaceRoutes(app, { db, sessions, now })
  registerRideRoutes(app, { db, sessions, now, notify: tellAccount })
  registerAvatarRoutes(app, { db, sessions, now })
  registerImageRoutes(app, { db, sessions, now })
  registerConnectionRoutes(app, { db, sessions })
  registerPeopleRoutes(app, { db, sessions })
  registerOauthRoutes(app, { db, sessions, now, config, oauth })
  registerOauthAdminRoutes(app, { db, now })
  registerPwaRoutes(app, { db, sessions, now })
  registerBannerRoutes(app, { db, sessions, now })
  registerMailRoutes(app, { db, sessions, mail, now, config })
  registerMealRoutes(app, { db, sessions, now, notify: tellAccount })
  registerMealAdminRoutes(app, { db, sessions, now })

  registerPushRoutes(app, { db, sessions, push })
  registerNotificationRoutes(app, { db, sessions, now })

  registerApplicationRoutes(app, {
    db,
    sessions,
    now,
    notifyOne: tellAccount,
    throttle: applicationMessages,
    notify: async (message) =>
      await notifyAdmins(db, tellAccount, {
        category: 'application',
        body: message,
        link: '/admin/applications',
      }),
  })
  registerApplicationReviewRoutes(app, { db, config, sessions, mail, now, notify: tellAccount })
  registerInviteRoutes(app, { db, sessions, now })
  registerRedemptionRoutes(app, {
    db,
    config,
    sessions,
    now,
    hash,
    gate,
    throttle: redemptions,
    notify: tellAccount,
  })
  registerAllergyRoutes(app, { db })
  registerAttendanceRoutes(app, { db, sessions, now, notify: tellAccount })
  registerBringRoutes(app, { db, sessions, now, notify: tellAccount })
  registerMeetingRoutes(app, { db, sessions, now, notify: tellAccount })
  registerPostRoutes(app, { db, sessions, now, notify: tellAccount })
  registerProfileRoutes(app, { db, sessions, now, notify: tellAccount })
  registerRosterRoutes(app, { db, sessions, now, notify: tellAccount })
  registerPaymentReminderRoutes(app, { db, sessions, config, now, notify: tellAccount })
  registerLeadRoleRoutes(app, { db, sessions, now, notify: tellAccount })
  registerBuildRoutes(app, { db, sessions, now, notify: tellAccount })
  registerFaqRoutes(app, { db, sessions, now, notify: tellAccount })
  registerFeedRoutes(app, { db, sessions })
  registerSessionRoutes(app, { db, sessions, now, notify: tellAccount })
  registerPantryRoutes(app, { db, sessions, now, grotti: grotti.link })
  registerPantryPlaceRoutes(app, { db, sessions, grotti: grotti.link })
  registerSpecialBuyRoutes(app, { db, sessions, now })
  registerGrottiRoutes(app, { db, sessions, now, config, http, grotti })
  registerShoppingRoutes(app, { db, sessions, now, grotti })
  registerSongRoutes(app, { db, sessions, now, notify: tellAccount })
  registerSongCategoryRoutes(app, { db, sessions })
  registerThreadRoutes(app, { db, sessions, now, notify: tellAccount })
  registerScheduleRoutes(app, { db, now })
  registerCalendarRoutes(app, { db, sessions })

  const webRoot = config.web_root
  const servesWebApp = webRoot !== undefined
  let sendShell: ReturnType<typeof createShellHandler> | undefined

  if (webRoot !== undefined) {
    const root = path.resolve(webRoot)
    assertServableWebRoot(root)

    sendShell = createShellHandler({
      db,
      config,
      now,
      template: prepareShell(readFileSync(path.join(root, 'index.html'), 'utf8')),
    })

    app.get('/', sendShell)
    app.get('/index.html', sendShell)

    await app.register(fastifyStatic, {
      root,
      globIgnore: ['index.html'],
      wildcard: false,

      setHeaders: (response, filePath) => {
        const cacheable = path.relative(root, filePath).startsWith(`assets${path.sep}`)
        response.header('cache-control', cacheable ? 'public, max-age=31536000, immutable' : 'no-cache')
      },
    })
  }

  app.setNotFoundHandler((request, reply) => {
    const notFound = () => sendError(reply, 404)
    const pathname = pathnameOf(request.url)

    if (isApiRequest(pathname)) return notFound()

    if (!servesWebApp || sendShell === undefined) return notFound()

    if (request.method !== 'GET' && request.method !== 'HEAD') return notFound()

    if (looksLikeAsset(pathname)) return notFound()

    return sendShell(request, reply)
  })

  return app
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Database
    config: Config
    grotti: Grotti
  }
}
