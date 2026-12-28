import type {
  ActiveEventResponse,
  AdminAccountDetailResponse,
  AdminAccountResponse,
  AdminAccountsResponse,
  AdminInvitesResponse,
  AllergyItem,
  AllergyItemsResponse,
  ApplicationDecisionResponse,
  ApplicationMessagesResponse,
  ApplicationResponse,
  ApplicationsResponse,
  ApprovedAccountsResponse,
  AttendanceResponse,
  BodyOf,
  BringListResponse,
  BringResponse,
  BuildProjectResponse,
  BuildProjectsResponse,
  CalendarFeedResponse,
  ChangelogResponse,
  ConnectionResponse,
  ConnectionsResponse,
  CopyFrom,
  CopySourcesResponse,
  ErrorCode,
  EventAttendeesResponse,
  EventOptionKind,
  EventOptionOrder,
  EventOptionResponse,
  EventOptionsResponse,
  EventPantryResponse,
  EventResponse,
  EventsResponse,
  FaqListResponse,
  FaqResponse,
  FeedKind,
  FeedResponse,
  FormQuestionOrder,
  FormQuestionResponse,
  FormQuestionsResponse,
  GrottiAuthorizeResponse,
  GrottiDisconnectResponse,
  GrottiResponse,
  IdentitiesResponse,
  ImageUploadResponse,
  InstallationResponse,
  InviteResponse,
  InviteState,
  LeadRoleLead,
  LeadRoleResponse,
  LeadRolesResponse,
  LeadRoleTeam,
  MailSettingsResponse,
  MailTestResponse,
  MapLinkResponse,
  MealResponse,
  MealSlotsResponse,
  MealsResponse,
  MeetingPointResponse,
  MeetingPointsResponse,
  MeetingResponse,
  MeetingsResponse,
  MemberRosterResponse,
  MeResponse,
  MyApplicationResponse,
  MyBurnsResponse,
  MyImagesResponse,
  NotificationLogResponse,
  NotificationSettings,
  NotificationsResponse,
  OAuthSettingsResponse,
  PantryItemResponse,
  PantryListResponse,
  PantryPlace,
  PantryPlacesResponse,
  PasskeysResponse,
  PaymentReminderResponse,
  PersonProfileResponse,
  PlaceOrder,
  PlaceResponse,
  PlacesResponse,
  PostResponse,
  PrivacyResponse,
  ProfileResponse,
  PushKeyResponse,
  RedeemResponse,
  ResetState,
  Ride,
  RidesResponse,
  RosterResponse,
  SessionResponse,
  SessionsResponse,
  ShoppingListResponse,
  ShoppingPutAwayResponse,
  SongbookResponse,
  SongCategoriesResponse,
  SongCategoryResponse,
  SongResponse,
  SpecialBuyAdopted,
  SpecialBuysResponse,
  TermsResponse,
  ThreadResponse,
  VersionResponse,
} from '@sage-burner/shared'
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'

import { apiRoutes, feedPath } from '@sage-burner/shared'

export interface ApiError extends Error {
  status: number
  code: string
  payload?: unknown
}

export const apiError = (status: number, code: string, message: string, payload?: unknown): ApiError =>
  Object.assign(new Error(message), { name: 'ApiError', status, code, payload })

const orderBody = (ids: readonly string[]) => ({ ids: [...ids] })

export const isApiError = (value: unknown): value is ApiError =>
  value instanceof Error && 'status' in value && 'code' in value

export const inAWhile = (seconds: number): string => {
  if (seconds === 1) return 'a second'
  if (seconds <= 90) return `${seconds} seconds`

  const minutes = Math.ceil(seconds / 60)

  return minutes === 1 ? 'a minute' : `${minutes} minutes`
}

export const waitFrom = (header: string | null): number | undefined => {
  const seconds = Number(header)

  return header !== null && Number.isInteger(seconds) && seconds > 0 ? seconds : undefined
}

const grottiMessages: ReadonlyMap<string, string> = new Map([
  ['grotti_unreachable', 'Grotti did not answer, so this may not have been saved. Look again in a while.'],
  ['grotti_stopped', 'The connection to Grotti has stopped. An organiser has to connect it again.'],
  ['grotti_refused', 'Grotti did not allow that.'],
  [
    'count_first',
    'There are several amounts of this that do not add up. Count it there first, and then say which box.',
  ],
  ['kept_in_grotti', 'Rooms are kept in Grotti now. Change them there.'],
] satisfies [ErrorCode, string][])

export const isAboutGrotti = (failure: unknown): boolean =>
  isApiError(failure) && grottiMessages.has(failure.code)

const messageFor = (status: number, retryAfter?: number) => {
  if (status === 401) return 'You need to sign in.'
  if (status === 403) return 'You do not have access to that.'
  if (status === 429) {
    return retryAfter === undefined
      ? 'Too many attempts just now. Wait a few seconds and try again.'
      : `Too many attempts just now. Try again in ${inAWhile(retryAfter)}.`
  }
  if (status === 404) return 'Not found.'
  if (status === 412 || status === 428) {
    return 'Somebody else changed this while you had it open. It has been refreshed — have a look and try again.'
  }
  if (status >= 500) return 'Something went wrong at our end. Please try again.'
  return `Request failed (${status}).`
}

const failureFrom = async (response: Response): Promise<{ code: string; payload?: unknown }> => {
  try {
    const body: unknown = await response.json()
    if (typeof body === 'object' && body !== null && 'error' in body) {
      const { error } = body
      if (typeof error === 'string') return { code: error, payload: body }
    }
    return { code: 'unknown', payload: body }
  } catch {
    return { code: 'unknown' }
  }
}

const failureToReach = (cause: unknown): ApiError =>
  cause instanceof DOMException && cause.name === 'AbortError'
    ? apiError(0, 'aborted', 'Request cancelled.')
    : apiError(0, 'network', 'Could not reach the server. Check your connection and try again.')

export type Guarded =
  | 'active-event'
  | 'build'
  | 'faq'
  | 'lead-roles'
  | 'meals'
  | 'options'
  | 'places'
  | 'sessions'
  | 'song'

interface Sendable {
  payload: BodyInit | undefined
  contentType: string | undefined
}

const sendable = (body: unknown): Sendable => {
  if (body === undefined) return { payload: undefined, contentType: undefined }

  if (typeof body === 'string') {
    throw new TypeError('A request body is an object here; this one is already serialised.')
  }

  if (body instanceof Blob) return { payload: body, contentType: body.type }

  return { payload: JSON.stringify(body), contentType: 'application/json' }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  signal?: AbortSignal
  version?: Guarded
}

export interface ClientDeps {
  onRead?: (response: Response) => void
}

export const serverDateOf = (response: Pick<Response, 'headers'>): string | undefined => {
  const header = response.headers.get('date')
  if (header === null) return undefined

  const at = Date.parse(header)

  return Number.isNaN(at) ? undefined : new Date(at).toISOString()
}

export const createApiClient = (doFetch: typeof fetch = globalThis.fetch, { onRead }: ClientDeps = {}) => {
  const versions = new Map<Guarded, string>()
  const readTimes = new WeakMap<AbortSignal, string>()

  const noteReadTime = (response: Response, signal?: AbortSignal) => {
    if (signal === undefined) return

    const at = serverDateOf(response)
    if (at === undefined) return

    const held = readTimes.get(signal)
    if (held === undefined || at < held) readTimes.set(signal, at)
  }

  const precondition = (method: string, version?: Guarded): Record<string, string> => {
    const held = version === undefined ? undefined : versions.get(version)

    return method === 'GET' || held === undefined ? {} : { 'if-match': held }
  }

  const noteVersion = (response: Response, version?: Guarded) => {
    if (version === undefined) return

    const tag = response.headers.get('etag')
    if (tag !== null) versions.set(version, tag)
  }

  const request = async <T>(path: string, options: RequestOptions = {}): Promise<T> => {
    const { method = 'GET', body, signal, version } = options

    let response: Response
    const { payload, contentType } = sendable(body)

    try {
      response = await doFetch(path, {
        method,
        signal,
        credentials: 'same-origin',
        headers: {
          ...(contentType === undefined ? {} : { 'content-type': contentType }),
          ...precondition(method, version),
        },
        body: payload,
      })
    } catch (cause) {
      throw failureToReach(cause)
    }

    noteVersion(response, version)

    if (!response.ok) {
      const failure = await failureFrom(response)
      throw apiError(
        response.status,
        failure.code,
        grottiMessages.get(failure.code) ??
          messageFor(response.status, waitFrom(response.headers.get('retry-after'))),
        failure.payload,
      )
    }

    if (method === 'GET') {
      noteReadTime(response, signal)
      onRead?.(response)
    }

    if (response.status === 204) return undefined as T

    let text: string
    try {
      text = await response.text()
    } catch (cause) {
      throw failureToReach(cause)
    }
    if (text.trim() === '') return undefined as T

    try {
      return JSON.parse(text) as T
    } catch {
      throw apiError(response.status, 'unparseable', messageFor(500))
    }
  }

  return {
    request,
    readAt: (signal: AbortSignal): string | undefined => readTimes.get(signal),

    getVersion: () => request<VersionResponse>(apiRoutes.getVersion.path()),

    getChangelog: (signal?: AbortSignal) =>
      request<ChangelogResponse>(apiRoutes.getChangelog.path(), { signal }),

    getInstallation: (signal?: AbortSignal) =>
      request<InstallationResponse>(apiRoutes.getInstallation.path(), { signal }),

    updateInstallation: (body: BodyOf<'updateInstallation'>) =>
      request<InstallationResponse>(apiRoutes.updateInstallation.path(), {
        method: apiRoutes.updateInstallation.method,
        body,
      }),

    getMyNotifications: (signal?: AbortSignal) =>
      request<NotificationsResponse>(apiRoutes.getMyNotifications.path(), { signal }),

    getNotificationLog: (signal?: AbortSignal) =>
      request<NotificationLogResponse>(apiRoutes.getNotificationLog.path(), { signal }),

    deleteMyNotification: (id: string) =>
      request<NotificationsResponse>(apiRoutes.deleteMyNotification.path(id), {
        method: apiRoutes.deleteMyNotification.method,
      }),

    markNotificationsSeen: () =>
      request<NotificationsResponse>(apiRoutes.markNotificationsSeen.path(), {
        method: apiRoutes.markNotificationsSeen.method,
      }),

    markTargetShown: (body: BodyOf<'markTargetShown'>) =>
      request<NotificationsResponse>(apiRoutes.markTargetShown.path(), {
        method: apiRoutes.markTargetShown.method,
        body,
      }),

    getMyNotificationSettings: (signal?: AbortSignal) =>
      request<NotificationSettings>(apiRoutes.getMyNotificationSettings.path(), { signal }),

    updateMyNotificationSettings: (body: BodyOf<'updateMyNotificationSettings'>) =>
      request<NotificationSettings>(apiRoutes.updateMyNotificationSettings.path(), {
        method: apiRoutes.updateMyNotificationSettings.method,
        body,
      }),

    getMe: (signal?: AbortSignal) => request<MeResponse>(apiRoutes.getMe.path(), { signal }),

    login: (body: BodyOf<'login'>) =>
      request<MeResponse>(apiRoutes.login.path(), { method: apiRoutes.login.method, body }),

    logout: () => request<MeResponse>(apiRoutes.logout.path(), { method: apiRoutes.logout.method }),

    requestPasswordReset: (body: BodyOf<'requestPasswordReset'>) =>
      request<void>(apiRoutes.requestPasswordReset.path(), {
        method: apiRoutes.requestPasswordReset.method,
        body,
      }),

    getPasswordResetState: (token: string, signal?: AbortSignal) =>
      request<ResetState>(apiRoutes.getPasswordResetState.path(token), { signal }),

    resetPassword: (token: string, body: BodyOf<'resetPassword'>) =>
      request<MeResponse>(apiRoutes.resetPassword.path(token), {
        method: apiRoutes.resetPassword.method,
        body,
      }),

    startPasskeyRegistration: () =>
      request<{ options: PublicKeyCredentialCreationOptionsJSON }>(
        apiRoutes.startPasskeyRegistration.path(),
        { method: apiRoutes.startPasskeyRegistration.method },
      ),

    addPasskey: (body: BodyOf<'addPasskey'>) =>
      request<PasskeysResponse>(apiRoutes.addPasskey.path(), {
        method: apiRoutes.addPasskey.method,
        body,
      }),

    getMyPasskeys: (signal?: AbortSignal) =>
      request<PasskeysResponse>(apiRoutes.getMyPasskeys.path(), { signal }),

    removePasskey: (id: string) =>
      request<PasskeysResponse>(apiRoutes.removePasskey.path(id), {
        method: apiRoutes.removePasskey.method,
      }),

    startPasskeyLogin: () =>
      request<{ options: PublicKeyCredentialRequestOptionsJSON }>(apiRoutes.startPasskeyLogin.path(), {
        method: apiRoutes.startPasskeyLogin.method,
      }),

    finishPasskeyLogin: (body: BodyOf<'finishPasskeyLogin'>) =>
      request<MeResponse>(apiRoutes.finishPasskeyLogin.path(), {
        method: apiRoutes.finishPasskeyLogin.method,
        body,
      }),

    getAdminAccounts: (signal?: AbortSignal) =>
      request<AdminAccountsResponse>(apiRoutes.getAdminAccounts.path(), { signal }),

    getAdminAccount: (accountId: string, signal?: AbortSignal) =>
      request<AdminAccountDetailResponse>(apiRoutes.getAdminAccount.path(accountId), { signal }),

    updateAdminAccount: (accountId: string, body: BodyOf<'updateAdminAccount'>) =>
      request<AdminAccountDetailResponse>(apiRoutes.updateAdminAccount.path(accountId), {
        method: apiRoutes.updateAdminAccount.method,
        body,
      }),

    getActiveEvent: (signal?: AbortSignal) =>
      request<ActiveEventResponse>(apiRoutes.getActiveEvent.path(), { signal, version: 'active-event' }),

    setAccountRoles: (accountId: string, body: BodyOf<'setAccountRoles'>) =>
      request<AdminAccountResponse>(apiRoutes.setAccountRoles.path(accountId), {
        method: apiRoutes.setAccountRoles.method,
        body,
      }),

    setAccountPassword: (accountId: string, body: BodyOf<'setAccountPassword'>) =>
      request<undefined>(apiRoutes.setAccountPassword.path(accountId), {
        method: apiRoutes.setAccountPassword.method,
        body,
      }),

    getMeals: (eventId: string, signal?: AbortSignal) =>
      request<MealsResponse>(apiRoutes.getMeals.path(eventId), { signal, version: 'meals' }),

    updateMeal: (id: string, body: BodyOf<'updateMeal'>) =>
      request<MealResponse>(apiRoutes.updateMeal.path(id), {
        method: apiRoutes.updateMeal.method,
        body,
        version: 'meals',
      }),

    setMealLead: (id: string, body: BodyOf<'setMealLead'>) =>
      request<MealResponse>(apiRoutes.setMealLead.path(id), { method: apiRoutes.setMealLead.method, body }),

    joinMealCrew: (id: string, role: 'cleanup' | 'helper', body: BodyOf<'joinMealCrew'>) =>
      request<MealResponse>(apiRoutes.joinMealCrew.path(id, role), {
        method: apiRoutes.joinMealCrew.method,
        body,
      }),

    leaveMealCrew: (id: string, role: 'cleanup' | 'helper', accountId: string) =>
      request<MealResponse>(apiRoutes.leaveMealCrew.path(id, role, accountId), {
        method: apiRoutes.leaveMealCrew.method,
      }),

    addMealIngredient: (id: string, body: BodyOf<'addMealIngredient'>) =>
      request<MealResponse>(apiRoutes.addMealIngredient.path(id), {
        method: apiRoutes.addMealIngredient.method,
        body,
      }),

    updateMealIngredient: (id: string, body: BodyOf<'updateMealIngredient'>) =>
      request<MealResponse>(apiRoutes.updateMealIngredient.path(id), {
        method: apiRoutes.updateMealIngredient.method,
        body,
      }),

    deleteMealIngredient: (id: string) =>
      request<undefined>(apiRoutes.deleteMealIngredient.path(id), {
        method: apiRoutes.deleteMealIngredient.method,
      }),

    markIngredientBought: (id: string) =>
      request<undefined>(apiRoutes.markIngredientBought.path(id), {
        method: apiRoutes.markIngredientBought.method,
      }),

    unmarkIngredientBought: (id: string) =>
      request<undefined>(apiRoutes.unmarkIngredientBought.path(id), {
        method: apiRoutes.unmarkIngredientBought.method,
      }),

    setMealIdea: (id: string, body: BodyOf<'setMealIdea'>) =>
      request<MealResponse>(apiRoutes.setMealIdea.path(id), {
        method: apiRoutes.setMealIdea.method,
        body,
        version: 'meals',
      }),

    updateMealIntro: (eventId: string, body: BodyOf<'updateMealIntro'>) =>
      request<{ meal_intro_markdown: string }>(apiRoutes.updateMealIntro.path(eventId), {
        method: apiRoutes.updateMealIntro.method,
        body,
        version: 'meals',
      }),

    getMealSlots: (eventId: string, signal?: AbortSignal) =>
      request<MealSlotsResponse>(apiRoutes.getMealSlots.path(eventId), { signal }),

    addMealSlot: (eventId: string, body: BodyOf<'addMealSlot'>) =>
      request<MealSlotsResponse>(apiRoutes.addMealSlot.path(eventId), {
        method: apiRoutes.addMealSlot.method,
        body,
      }),

    updateMealSlot: (id: string, body: BodyOf<'updateMealSlot'>) =>
      request<MealSlotsResponse>(apiRoutes.updateMealSlot.path(id), {
        method: apiRoutes.updateMealSlot.method,
        body,
      }),

    deleteMealSlot: (id: string) =>
      request<undefined>(apiRoutes.deleteMealSlot.path(id), { method: apiRoutes.deleteMealSlot.method }),

    generateMeals: (eventId: string) =>
      request<{ meals: MealsResponse['meals'] }>(apiRoutes.generateMeals.path(eventId), {
        method: apiRoutes.generateMeals.method,
      }),

    addMeal: (eventId: string, body: BodyOf<'addMeal'>) =>
      request<MealResponse>(apiRoutes.addMeal.path(eventId), { method: apiRoutes.addMeal.method, body }),

    deleteMeal: (id: string) =>
      request<undefined>(apiRoutes.deleteMeal.path(id), { method: apiRoutes.deleteMeal.method }),

    setMyAvatar: (image: Blob) =>
      request<{ avatar: string }>(apiRoutes.setMyAvatar.path(), {
        method: apiRoutes.setMyAvatar.method,
        body: image,
      }),

    removeMyAvatar: () =>
      request<undefined>(apiRoutes.removeMyAvatar.path(), { method: apiRoutes.removeMyAvatar.method }),

    getCalendarToken: (eventId: string, signal?: AbortSignal) =>
      request<CalendarFeedResponse>(apiRoutes.getCalendarToken.path(eventId), { signal }),

    rotateCalendarToken: (eventId: string) =>
      request<CalendarFeedResponse>(apiRoutes.rotateCalendarToken.path(eventId), {
        method: apiRoutes.rotateCalendarToken.method,
      }),

    getPrivacy: (signal?: AbortSignal) => request<PrivacyResponse>(apiRoutes.getPrivacy.path(), { signal }),

    getTerms: (signal?: AbortSignal) => request<TermsResponse>(apiRoutes.getTerms.path(), { signal }),

    getMyIdentities: (signal?: AbortSignal) =>
      request<IdentitiesResponse>(apiRoutes.getMyIdentities.path(), { signal }),

    removeMyIdentity: (provider: string) =>
      request<undefined>(apiRoutes.removeMyIdentity.path(provider), {
        method: apiRoutes.removeMyIdentity.method,
      }),

    getOauthSettings: (provider: string, signal?: AbortSignal) =>
      request<OAuthSettingsResponse>(apiRoutes.getOauthSettings.path(provider), { signal }),

    updateOauthSettings: (provider: string, body: BodyOf<'updateOauthSettings'>) =>
      request<OAuthSettingsResponse>(apiRoutes.updateOauthSettings.path(provider), {
        method: apiRoutes.updateOauthSettings.method,
        body,
      }),

    removeOauthSettings: (provider: string) =>
      request<OAuthSettingsResponse>(apiRoutes.removeOauthSettings.path(provider), {
        method: apiRoutes.removeOauthSettings.method,
      }),

    getAccountProfile: (accountId: string, signal?: AbortSignal) =>
      request<PersonProfileResponse>(apiRoutes.accountProfile.path(accountId), { signal }),

    getMyConnections: (signal?: AbortSignal) =>
      request<ConnectionsResponse>(apiRoutes.getMyConnections.path(), { signal }),

    addMyConnection: (body: BodyOf<'addMyConnection'>) =>
      request<ConnectionResponse>(apiRoutes.addMyConnection.path(), {
        method: apiRoutes.addMyConnection.method,
        body,
      }),

    updateMyConnection: (id: string, body: BodyOf<'updateMyConnection'>) =>
      request<ConnectionResponse>(apiRoutes.updateMyConnection.path(id), {
        method: apiRoutes.updateMyConnection.method,
        body,
      }),

    removeMyConnection: (id: string) =>
      request<undefined>(apiRoutes.removeMyConnection.path(id), {
        method: apiRoutes.removeMyConnection.method,
      }),

    reorderMyConnections: (ids: string[]) =>
      request<ConnectionsResponse>(apiRoutes.reorderMyConnections.path(), {
        method: apiRoutes.reorderMyConnections.method,
        body: { ids },
      }),

    uploadImage: (image: Blob) =>
      request<ImageUploadResponse>(apiRoutes.uploadImage.path(), {
        method: apiRoutes.uploadImage.method,
        body: image,
      }),

    getMyImages: (signal?: AbortSignal) =>
      request<MyImagesResponse>(apiRoutes.getMyImages.path(), { signal }),

    removeMyImage: (id: string) =>
      request<undefined>(apiRoutes.removeMyImage.path(id), { method: apiRoutes.removeMyImage.method }),

    setInstallationIcon: (image: Blob) =>
      request<{ icon: string }>(apiRoutes.setInstallationIcon.path(), {
        method: apiRoutes.setInstallationIcon.method,
        body: image,
      }),

    setInstallationBanner: (image: Blob) =>
      request<{ banner: string }>(apiRoutes.setInstallationBanner.path(), {
        method: apiRoutes.setInstallationBanner.method,
        body: image,
      }),

    removeInstallationBanner: () =>
      request<undefined>(apiRoutes.removeInstallationBanner.path(), {
        method: apiRoutes.removeInstallationBanner.method,
      }),

    removeInstallationIcon: () =>
      request<undefined>(apiRoutes.removeInstallationIcon.path(), {
        method: apiRoutes.removeInstallationIcon.method,
      }),

    getMailSettings: (signal?: AbortSignal) =>
      request<MailSettingsResponse>(apiRoutes.getMailSettings.path(), { signal }),

    updateMailSettings: (body: BodyOf<'updateMailSettings'>) =>
      request<MailSettingsResponse>(apiRoutes.updateMailSettings.path(), {
        method: apiRoutes.updateMailSettings.method,
        body,
      }),

    removeMailSettings: () =>
      request<MailSettingsResponse>(apiRoutes.removeMailSettings.path(), {
        method: apiRoutes.removeMailSettings.method,
      }),

    sendDigestPreview: (body: BodyOf<'sendDigestPreview'>) =>
      request<MailTestResponse>(apiRoutes.sendDigestPreview.path(), {
        method: apiRoutes.sendDigestPreview.method,
        body,
      }),
    sendTestEmail: () =>
      request<MailTestResponse>(apiRoutes.sendTestEmail.path(), {
        method: apiRoutes.sendTestEmail.method,
      }),

    setThreadFollow: (id: string, body: BodyOf<'setThreadFollow'>) =>
      request<ThreadResponse>(apiRoutes.setThreadFollow.path(id), {
        method: apiRoutes.setThreadFollow.method,
        body,
      }),

    supportThread: (id: string) =>
      request<ThreadResponse>(apiRoutes.supportThread.path(id), {
        method: apiRoutes.supportThread.method,
      }),

    withdrawSupportForThread: (id: string) =>
      request<ThreadResponse>(apiRoutes.withdrawSupportForThread.path(id), {
        method: apiRoutes.withdrawSupportForThread.method,
      }),

    supportComment: (id: string) =>
      request<ThreadResponse>(apiRoutes.supportComment.path(id), {
        method: apiRoutes.supportComment.method,
      }),

    withdrawSupportForComment: (id: string) =>
      request<ThreadResponse>(apiRoutes.withdrawSupportForComment.path(id), {
        method: apiRoutes.withdrawSupportForComment.method,
      }),

    getApplicationMessages: (id: string, signal?: AbortSignal) =>
      request<ApplicationMessagesResponse>(apiRoutes.getApplicationMessages.path(id), { signal }),

    sendApplicationMessage: (id: string, body: BodyOf<'sendApplicationMessage'>) =>
      request<ApplicationMessagesResponse>(apiRoutes.sendApplicationMessage.path(id), {
        method: apiRoutes.sendApplicationMessage.method,
        body,
      }),

    sendMyApplicationMessage: (body: BodyOf<'sendMyApplicationMessage'>) =>
      request<ApplicationMessagesResponse>(apiRoutes.sendMyApplicationMessage.path(), {
        method: apiRoutes.sendMyApplicationMessage.method,
        body,
      }),

    signUp: (body: BodyOf<'signUp'>) =>
      request<MeResponse>(apiRoutes.signUp.path(), { method: apiRoutes.signUp.method, body }),

    getMyApplication: (signal?: AbortSignal) =>
      request<MyApplicationResponse>(apiRoutes.getMyApplication.path(), { signal }),

    getMapLink: (signal?: AbortSignal) => request<MapLinkResponse>(apiRoutes.getMapLink.path(), { signal }),

    setMapLink: (body: BodyOf<'setMapLink'>) =>
      request<MapLinkResponse>(apiRoutes.setMapLink.path(), {
        method: apiRoutes.setMapLink.method,
        body,
      }),

    getFeed: (kinds: readonly FeedKind[], signal?: AbortSignal) =>
      request<FeedResponse>(feedPath(kinds), { signal }),

    getFaq: (eventId: string, signal?: AbortSignal) =>
      request<FaqListResponse>(apiRoutes.getFaq.path(eventId), { signal, version: 'faq' }),

    addFaqEntry: (eventId: string, body: BodyOf<'addFaqEntry'>) =>
      request<FaqResponse>(apiRoutes.addFaqEntry.path(eventId), {
        method: apiRoutes.addFaqEntry.method,
        body,
      }),

    updateFaqEntry: (id: string, body: BodyOf<'updateFaqEntry'>) =>
      request<FaqResponse>(apiRoutes.updateFaqEntry.path(id), {
        method: apiRoutes.updateFaqEntry.method,
        body,
        version: 'faq',
      }),

    deleteFaqEntry: (id: string) =>
      request<undefined>(apiRoutes.deleteFaqEntry.path(id), {
        method: apiRoutes.deleteFaqEntry.method,
        version: 'faq',
      }),

    reorderFaq: (eventId: string, ids: string[]) =>
      request<FaqListResponse>(apiRoutes.reorderFaq.path(eventId), {
        method: apiRoutes.reorderFaq.method,
        body: { ids },
        version: 'faq',
      }),

    getFaqSources: (eventId: string, signal?: AbortSignal) =>
      request<CopySourcesResponse>(apiRoutes.getFaqSources.path(eventId), { signal }),

    copyFaq: (eventId: string, from_event_id: string) =>
      request<FaqListResponse>(apiRoutes.copyFaq.path(eventId), {
        method: apiRoutes.copyFaq.method,
        body: { from_event_id },
      }),

    getSessions: (eventId: string, signal?: AbortSignal) =>
      request<SessionsResponse>(apiRoutes.getSessions.path(eventId), { signal, version: 'sessions' }),

    offerSession: (eventId: string, body: BodyOf<'offerSession'>) =>
      request<SessionResponse>(apiRoutes.offerSession.path(eventId), {
        method: apiRoutes.offerSession.method,
        body,
      }),

    updateSession: (id: string, body: BodyOf<'updateSession'>) =>
      request<SessionResponse>(apiRoutes.updateSession.path(id), {
        method: apiRoutes.updateSession.method,
        body,
        version: 'sessions',
      }),

    withdrawSession: (id: string) =>
      request<undefined>(apiRoutes.withdrawSession.path(id), { method: apiRoutes.withdrawSession.method }),

    mergeSession: (id: string, body: BodyOf<'mergeSession'>) =>
      request<SessionResponse>(apiRoutes.mergeSession.path(id), {
        method: apiRoutes.mergeSession.method,
        body,
      }),

    restoreSession: (id: string) =>
      request<SessionResponse>(apiRoutes.restoreSession.path(id), {
        method: apiRoutes.restoreSession.method,
      }),

    helpWithSession: (id: string, body: BodyOf<'helpWithSession'>) =>
      request<SessionResponse>(apiRoutes.helpWithSession.path(id), {
        method: apiRoutes.helpWithSession.method,
        body,
      }),

    stopHelpingWithSession: (id: string, accountId: string) =>
      request<SessionResponse>(apiRoutes.stopHelpingWithSession.path(id, accountId), {
        method: apiRoutes.stopHelpingWithSession.method,
      }),

    getThread: (id: string, signal?: AbortSignal) =>
      request<ThreadResponse>(apiRoutes.getThread.path(id), { signal }),

    postComment: (id: string, body: BodyOf<'postComment'>) =>
      request<ThreadResponse>(apiRoutes.postComment.path(id), {
        method: apiRoutes.postComment.method,
        body,
      }),

    updateComment: (id: string, body: BodyOf<'updateComment'>) =>
      request<ThreadResponse>(apiRoutes.updateComment.path(id), {
        method: apiRoutes.updateComment.method,
        body,
      }),

    deleteComment: (id: string) =>
      request<ThreadResponse>(apiRoutes.deleteComment.path(id), {
        method: apiRoutes.deleteComment.method,
      }),

    supportSession: (id: string) =>
      request<SessionResponse>(apiRoutes.supportSession.path(id), {
        method: apiRoutes.supportSession.method,
      }),

    withdrawSupportForSession: (id: string) =>
      request<SessionResponse>(apiRoutes.withdrawSupportForSession.path(id), {
        method: apiRoutes.withdrawSupportForSession.method,
      }),

    getEventAttendees: (eventId: string, signal?: AbortSignal) =>
      request<EventAttendeesResponse>(apiRoutes.getEventAttendees.path(eventId), { signal }),

    getApprovedAccounts: (signal?: AbortSignal) =>
      request<ApprovedAccountsResponse>(apiRoutes.getApprovedAccounts.path(), { signal }),

    getGrotti: (signal?: AbortSignal) => request<GrottiResponse>(apiRoutes.getGrotti.path(), { signal }),

    connectGrotti: (body: BodyOf<'connectGrotti'>) =>
      request<GrottiAuthorizeResponse>(apiRoutes.connectGrotti.path(), {
        method: apiRoutes.connectGrotti.method,
        body,
      }),

    chooseGrottiHousehold: (body: BodyOf<'chooseGrottiHousehold'>) =>
      request<unknown>(apiRoutes.chooseGrottiHousehold.path(), {
        method: apiRoutes.chooseGrottiHousehold.method,
        body,
      }),

    moveToGrotti: () =>
      request<unknown>(apiRoutes.moveToGrotti.path(), { method: apiRoutes.moveToGrotti.method }),

    disconnectGrotti: () =>
      request<GrottiDisconnectResponse>(apiRoutes.disconnectGrotti.path(), {
        method: apiRoutes.disconnectGrotti.method,
      }),

    setBurnShoppingList: (eventId: string, body: BodyOf<'setBurnShoppingList'>) =>
      request<GrottiResponse>(apiRoutes.setBurnShoppingList.path(eventId), {
        method: apiRoutes.setBurnShoppingList.method,
        body,
      }),

    getShoppingList: (eventId: string, signal?: AbortSignal) =>
      request<ShoppingListResponse>(apiRoutes.getShoppingList.path(eventId), { signal }),

    setBuyingFor: (eventId: string, body: BodyOf<'setBuyingFor'>) =>
      request<ShoppingListResponse>(apiRoutes.setBuyingFor.path(eventId), {
        method: apiRoutes.setBuyingFor.method,
        body,
      }),

    tickShoppingItem: (eventId: string, itemId: string, body: BodyOf<'tickShoppingItem'>) =>
      request<undefined>(apiRoutes.tickShoppingItem.path(eventId, itemId), {
        method: apiRoutes.tickShoppingItem.method,
        body,
      }),

    untickShoppingItem: (eventId: string, itemId: string, body: BodyOf<'untickShoppingItem'>) =>
      request<undefined>(apiRoutes.untickShoppingItem.path(eventId, itemId), {
        method: apiRoutes.untickShoppingItem.method,
        body,
      }),

    clearShopping: (eventId: string, body: BodyOf<'clearShopping'>) =>
      request<undefined>(apiRoutes.clearShopping.path(eventId), {
        method: apiRoutes.clearShopping.method,
        body,
      }),

    putShoppingAway: (eventId: string, body: BodyOf<'putShoppingAway'>) =>
      request<ShoppingPutAwayResponse>(apiRoutes.putShoppingAway.path(eventId), {
        method: apiRoutes.putShoppingAway.method,
        body,
      }),

    getPantry: (signal?: AbortSignal) => request<PantryListResponse>(apiRoutes.getPantry.path(), { signal }),

    setPantryStock: (id: string, body: BodyOf<'setPantryStock'>) =>
      request<PantryItemResponse>(apiRoutes.setPantryStock.path(id), {
        method: apiRoutes.setPantryStock.method,
        body,
      }),

    addPantryItem: (body: BodyOf<'addPantryItem'>) =>
      request<PantryItemResponse>(apiRoutes.addPantryItem.path(), {
        method: apiRoutes.addPantryItem.method,
        body,
      }),

    updatePantryItem: (id: string, body: BodyOf<'updatePantryItem'>) =>
      request<PantryItemResponse>(apiRoutes.updatePantryItem.path(id), {
        method: apiRoutes.updatePantryItem.method,
        body,
      }),

    withdrawPantryItem: (id: string) =>
      request<undefined>(apiRoutes.withdrawPantryItem.path(id), {
        method: apiRoutes.withdrawPantryItem.method,
      }),

    restorePantryItem: (id: string) =>
      request<PantryItemResponse>(apiRoutes.restorePantryItem.path(id), {
        method: apiRoutes.restorePantryItem.method,
      }),

    flagPantryNeedMore: (id: string) =>
      request<undefined>(apiRoutes.flagPantryNeedMore.path(id), {
        method: apiRoutes.flagPantryNeedMore.method,
      }),

    unflagPantryNeedMore: (id: string) =>
      request<undefined>(apiRoutes.unflagPantryNeedMore.path(id), {
        method: apiRoutes.unflagPantryNeedMore.method,
      }),

    getSpecialBuys: (signal?: AbortSignal) =>
      request<SpecialBuysResponse>(apiRoutes.getSpecialBuys.path(), { signal }),

    adoptSpecialBuy: (id: string, body: BodyOf<'adoptSpecialBuy'>) =>
      request<SpecialBuyAdopted>(apiRoutes.adoptSpecialBuy.path(id), {
        method: apiRoutes.adoptSpecialBuy.method,
        body,
      }),

    getPantryPlaces: (signal?: AbortSignal) =>
      request<PantryPlacesResponse>(apiRoutes.getPantryPlaces.path(), { signal }),

    addPantryPlace: (body: BodyOf<'addPantryPlace'>) =>
      request<{ place: PantryPlace }>(apiRoutes.addPantryPlace.path(), {
        method: apiRoutes.addPantryPlace.method,
        body,
      }),

    updatePantryPlace: (id: string, body: BodyOf<'updatePantryPlace'>) =>
      request<{ place: PantryPlace }>(apiRoutes.updatePantryPlace.path(id), {
        method: apiRoutes.updatePantryPlace.method,
        body,
      }),

    deletePantryPlace: (id: string) =>
      request<undefined>(apiRoutes.deletePantryPlace.path(id), {
        method: apiRoutes.deletePantryPlace.method,
      }),

    reorderPantryPlaces: (ids: readonly string[]) =>
      request<PantryPlacesResponse>(apiRoutes.reorderPantryPlaces.path(), {
        method: apiRoutes.reorderPantryPlaces.method,
        body: orderBody(ids) satisfies BodyOf<'reorderPantryPlaces'>,
      }),

    putPantrySpot: (id: string, placeId: string, body: BodyOf<'putPantrySpot'>) =>
      request<PantryItemResponse>(apiRoutes.putPantrySpot.path(id, placeId), {
        method: apiRoutes.putPantrySpot.method,
        body,
      }),

    removePantrySpot: (id: string, placeId: string) =>
      request<undefined>(apiRoutes.removePantrySpot.path(id, placeId), {
        method: apiRoutes.removePantrySpot.method,
      }),

    getEventPantry: (eventId: string, signal?: AbortSignal) =>
      request<EventPantryResponse>(apiRoutes.getEventPantry.path(eventId), { signal }),

    heartPantryItem: (eventId: string, itemId: string) =>
      request<undefined>(apiRoutes.heartPantryItem.path(eventId, itemId), {
        method: apiRoutes.heartPantryItem.method,
      }),

    unheartPantryItem: (eventId: string, itemId: string) =>
      request<undefined>(apiRoutes.unheartPantryItem.path(eventId, itemId), {
        method: apiRoutes.unheartPantryItem.method,
      }),

    markPantryBought: (eventId: string, itemId: string) =>
      request<undefined>(apiRoutes.markPantryBought.path(eventId, itemId), {
        method: apiRoutes.markPantryBought.method,
      }),

    unmarkPantryBought: (eventId: string, itemId: string) =>
      request<undefined>(apiRoutes.unmarkPantryBought.path(eventId, itemId), {
        method: apiRoutes.unmarkPantryBought.method,
      }),

    getSongbook: (signal?: AbortSignal) =>
      request<SongbookResponse>(apiRoutes.getSongbook.path(), { signal }),

    getSong: (id: string, signal?: AbortSignal) =>
      request<SongResponse>(apiRoutes.getSong.path(id), { signal, version: 'song' }),

    addSong: (body: BodyOf<'addSong'>) =>
      request<SongResponse>(apiRoutes.addSong.path(), { method: apiRoutes.addSong.method, body }),

    updateSong: (id: string, body: BodyOf<'updateSong'>) =>
      request<SongResponse>(apiRoutes.updateSong.path(id), {
        method: apiRoutes.updateSong.method,
        body,
        version: 'song',
      }),

    deleteSong: (id: string) =>
      request<undefined>(apiRoutes.deleteSong.path(id), { method: apiRoutes.deleteSong.method }),

    restoreSong: (id: string) =>
      request<SongResponse>(apiRoutes.restoreSong.path(id), {
        method: apiRoutes.restoreSong.method,
        version: 'song',
      }),

    getSongCategories: (signal?: AbortSignal) =>
      request<SongCategoriesResponse>(apiRoutes.getSongCategories.path(), { signal }),

    addSongCategory: (body: BodyOf<'addSongCategory'>) =>
      request<SongCategoryResponse>(apiRoutes.addSongCategory.path(), {
        method: apiRoutes.addSongCategory.method,
        body,
      }),

    updateSongCategory: (id: string, body: BodyOf<'updateSongCategory'>) =>
      request<SongCategoryResponse>(apiRoutes.updateSongCategory.path(id), {
        method: apiRoutes.updateSongCategory.method,
        body,
      }),

    deleteSongCategory: (id: string) =>
      request<undefined>(apiRoutes.deleteSongCategory.path(id), {
        method: apiRoutes.deleteSongCategory.method,
      }),

    reorderSongCategories: (ids: readonly string[]) =>
      request<SongCategoriesResponse>(apiRoutes.reorderSongCategories.path(), {
        method: apiRoutes.reorderSongCategories.method,
        body: orderBody(ids) satisfies BodyOf<'reorderSongCategories'>,
      }),

    getLeadRoles: (eventId: string, signal?: AbortSignal) =>
      request<LeadRolesResponse>(apiRoutes.getLeadRoles.path(eventId), { signal, version: 'lead-roles' }),

    addLeadRole: (eventId: string, body: BodyOf<'addLeadRole'>) =>
      request<LeadRoleResponse>(apiRoutes.addLeadRole.path(eventId), {
        method: apiRoutes.addLeadRole.method,
        body,
      }),

    updateLeadRole: (id: string, body: BodyOf<'updateLeadRole'>) =>
      request<LeadRoleResponse>(apiRoutes.updateLeadRole.path(id), {
        method: apiRoutes.updateLeadRole.method,
        body,
        version: 'lead-roles',
      }),

    deleteLeadRole: (id: string) =>
      request<undefined>(apiRoutes.deleteLeadRole.path(id), { method: apiRoutes.deleteLeadRole.method }),

    setLeadRoleLead: (id: string, accountId: string | null) =>
      request<LeadRoleResponse>(apiRoutes.setLeadRoleLead.path(id), {
        method: apiRoutes.setLeadRoleLead.method,
        body: { account_id: accountId } satisfies LeadRoleLead,
      }),

    joinLeadRoleTeam: (id: string, accountId: string) =>
      request<LeadRoleResponse>(apiRoutes.joinLeadRoleTeam.path(id), {
        method: apiRoutes.joinLeadRoleTeam.method,
        body: { account_id: accountId } satisfies LeadRoleTeam,
      }),

    leaveLeadRoleTeam: (id: string, accountId: string) =>
      request<undefined>(apiRoutes.leaveLeadRoleTeam.path(id, accountId), {
        method: apiRoutes.leaveLeadRoleTeam.method,
      }),

    getLeadRoleSources: (eventId: string, signal?: AbortSignal) =>
      request<CopySourcesResponse>(apiRoutes.getLeadRoleSources.path(eventId), { signal }),

    copyLeadRoles: (eventId: string, fromEventId: string) =>
      request<LeadRolesResponse>(apiRoutes.copyLeadRoles.path(eventId), {
        method: apiRoutes.copyLeadRoles.method,
        body: { from_event_id: fromEventId } satisfies CopyFrom,
      }),

    getPlaces: (eventId: string, signal?: AbortSignal) =>
      request<PlacesResponse>(apiRoutes.getPlaces.path(eventId), { signal, version: 'places' }),

    addPlace: (eventId: string, body: BodyOf<'addPlace'>) =>
      request<PlaceResponse>(apiRoutes.addPlace.path(eventId), {
        method: apiRoutes.addPlace.method,
        body,
      }),

    updatePlace: (id: string, body: BodyOf<'updatePlace'>) =>
      request<PlaceResponse>(apiRoutes.updatePlace.path(id), {
        method: apiRoutes.updatePlace.method,
        body,
        version: 'places',
      }),

    deletePlace: (id: string) =>
      request<undefined>(apiRoutes.deletePlace.path(id), { method: apiRoutes.deletePlace.method }),

    reorderPlaces: (eventId: string, ids: readonly string[]) =>
      request<PlacesResponse>(apiRoutes.reorderPlaces.path(eventId), {
        method: apiRoutes.reorderPlaces.method,
        body: orderBody(ids) satisfies PlaceOrder,
        version: 'places',
      }),

    getPlaceSources: (eventId: string, signal?: AbortSignal) =>
      request<CopySourcesResponse>(apiRoutes.getPlaceSources.path(eventId), { signal }),

    copyPlaces: (eventId: string, fromEventId: string) =>
      request<PlacesResponse>(apiRoutes.copyPlaces.path(eventId), {
        method: apiRoutes.copyPlaces.method,
        body: { from_event_id: fromEventId } satisfies CopyFrom,
      }),

    getRides: (eventId: string, signal?: AbortSignal) =>
      request<RidesResponse>(apiRoutes.getRides.path(eventId), { signal }),

    addRide: (eventId: string, body: BodyOf<'addRide'>) =>
      request<{ ride: Ride }>(apiRoutes.addRide.path(eventId), {
        method: apiRoutes.addRide.method,
        body,
      }),

    updateRide: (id: string, body: BodyOf<'updateRide'>) =>
      request<{ ride: Ride }>(apiRoutes.updateRide.path(id), {
        method: apiRoutes.updateRide.method,
        body,
      }),

    deleteRide: (id: string) =>
      request<undefined>(apiRoutes.deleteRide.path(id), { method: apiRoutes.deleteRide.method }),

    getMeetingPoints: (eventId: string, signal?: AbortSignal) =>
      request<MeetingPointsResponse>(apiRoutes.getMeetingPoints.path(eventId), { signal }),

    addMeetingPoint: (eventId: string, body: BodyOf<'addMeetingPoint'>) =>
      request<MeetingPointResponse>(apiRoutes.addMeetingPoint.path(eventId), {
        method: apiRoutes.addMeetingPoint.method,
        body,
      }),

    updateMeetingPoint: (id: string, body: BodyOf<'updateMeetingPoint'>) =>
      request<MeetingPointResponse>(apiRoutes.updateMeetingPoint.path(id), {
        method: apiRoutes.updateMeetingPoint.method,
        body,
      }),

    deleteMeetingPoint: (id: string) =>
      request<undefined>(apiRoutes.deleteMeetingPoint.path(id), {
        method: apiRoutes.deleteMeetingPoint.method,
      }),

    decidePoint: (id: string, body: BodyOf<'decidePoint'>) =>
      request<MeetingPointResponse>(apiRoutes.decidePoint.path(id), {
        method: apiRoutes.decidePoint.method,
        body,
      }),

    getMeetings: (eventId: string, signal?: AbortSignal) =>
      request<MeetingsResponse>(apiRoutes.getMeetings.path(eventId), { signal }),

    addMeeting: (eventId: string, body: BodyOf<'addMeeting'>) =>
      request<MeetingResponse>(apiRoutes.addMeeting.path(eventId), {
        method: apiRoutes.addMeeting.method,
        body,
      }),

    updateMeeting: (id: string, body: BodyOf<'updateMeeting'>) =>
      request<MeetingResponse>(apiRoutes.updateMeeting.path(id), {
        method: apiRoutes.updateMeeting.method,
        body,
      }),

    deleteMeeting: (id: string) =>
      request<undefined>(apiRoutes.deleteMeeting.path(id), {
        method: apiRoutes.deleteMeeting.method,
      }),

    getBuildProjects: (eventId: string, signal?: AbortSignal) =>
      request<BuildProjectsResponse>(apiRoutes.getBuildProjects.path(eventId), { signal, version: 'build' }),

    addBuildProject: (eventId: string, body: BodyOf<'addBuildProject'>) =>
      request<BuildProjectResponse>(apiRoutes.addBuildProject.path(eventId), {
        method: apiRoutes.addBuildProject.method,
        body,
      }),

    updateBuildProject: (id: string, body: BodyOf<'updateBuildProject'>) =>
      request<BuildProjectResponse>(apiRoutes.updateBuildProject.path(id), {
        method: apiRoutes.updateBuildProject.method,
        body,
        version: 'build',
      }),

    reorderBuildProjects: (eventId: string, body: BodyOf<'reorderBuildProjects'>) =>
      request<BuildProjectsResponse>(apiRoutes.reorderBuildProjects.path(eventId), {
        method: apiRoutes.reorderBuildProjects.method,
        body,
        version: 'build',
      }),

    deleteBuildProject: (id: string) =>
      request<undefined>(apiRoutes.deleteBuildProject.path(id), {
        method: apiRoutes.deleteBuildProject.method,
      }),

    restoreBuildProject: (id: string) =>
      request<BuildProjectResponse>(apiRoutes.restoreBuildProject.path(id), {
        method: apiRoutes.restoreBuildProject.method,
      }),

    setBuildLead: (id: string, accountId: string | null) =>
      request<BuildProjectResponse>(apiRoutes.setBuildLead.path(id), {
        method: apiRoutes.setBuildLead.method,
        body: { account_id: accountId } satisfies BodyOf<'setBuildLead'>,
      }),

    addBuildHelper: (id: string, accountId: string) =>
      request<BuildProjectResponse>(apiRoutes.addBuildHelper.path(id), {
        method: apiRoutes.addBuildHelper.method,
        body: { account_id: accountId } satisfies BodyOf<'addBuildHelper'>,
      }),

    removeBuildHelper: (id: string, accountId: string) =>
      request<undefined>(apiRoutes.removeBuildHelper.path(id, accountId), {
        method: apiRoutes.removeBuildHelper.method,
      }),

    addBuildItem: (id: string, body: BodyOf<'addBuildItem'>) =>
      request<BuildProjectResponse>(apiRoutes.addBuildItem.path(id), {
        method: apiRoutes.addBuildItem.method,
        body,
      }),

    updateBuildItem: (itemId: string, body: BodyOf<'updateBuildItem'>) =>
      request<BuildProjectResponse>(apiRoutes.updateBuildItem.path(itemId), {
        method: apiRoutes.updateBuildItem.method,
        body,
      }),

    deleteBuildItem: (itemId: string) =>
      request<undefined>(apiRoutes.deleteBuildItem.path(itemId), {
        method: apiRoutes.deleteBuildItem.method,
      }),

    getBringList: (eventId: string, signal?: AbortSignal) =>
      request<BringListResponse>(apiRoutes.getBringList.path(eventId), { signal }),

    addBringItem: (eventId: string, body: BodyOf<'addBringItem'>) =>
      request<BringResponse>(apiRoutes.addBringItem.path(eventId), {
        method: apiRoutes.addBringItem.method,
        body,
      }),

    updateBringItem: (id: string, body: BodyOf<'updateBringItem'>) =>
      request<BringResponse>(apiRoutes.updateBringItem.path(id), {
        method: apiRoutes.updateBringItem.method,
        body,
      }),

    deleteBringItem: (id: string) =>
      request<undefined>(apiRoutes.deleteBringItem.path(id), {
        method: apiRoutes.deleteBringItem.method,
      }),

    bringThis: (id: string, body: BodyOf<'bringThis'>) =>
      request<BringResponse>(apiRoutes.bringThis.path(id), {
        method: apiRoutes.bringThis.method,
        body,
      }),

    stopBringingThis: (id: string, accountId: string) =>
      request<BringResponse>(apiRoutes.stopBringingThis.path(id, accountId), {
        method: apiRoutes.stopBringingThis.method,
      }),

    addPost: (eventId: string, body: BodyOf<'addPost'>) =>
      request<PostResponse>(apiRoutes.addPost.path(eventId), {
        method: apiRoutes.addPost.method,
        body,
      }),

    updatePost: (id: string, body: BodyOf<'updatePost'>) =>
      request<PostResponse>(apiRoutes.updatePost.path(id), {
        method: apiRoutes.updatePost.method,
        body,
      }),

    deletePost: (id: string) =>
      request<undefined>(apiRoutes.deletePost.path(id), { method: apiRoutes.deletePost.method }),

    getEventOptions: (eventId: string, signal?: AbortSignal) =>
      request<EventOptionsResponse>(apiRoutes.getEventOptions.path(eventId), { signal, version: 'options' }),

    addEventOption: (eventId: string, body: BodyOf<'addEventOption'>) =>
      request<EventOptionResponse>(apiRoutes.addEventOption.path(eventId), {
        method: apiRoutes.addEventOption.method,
        body,
      }),

    updateEventOption: (id: string, body: BodyOf<'updateEventOption'>) =>
      request<EventOptionResponse>(apiRoutes.updateEventOption.path(id), {
        method: apiRoutes.updateEventOption.method,
        body,
        version: 'options',
      }),

    deleteEventOption: (id: string) =>
      request<undefined>(apiRoutes.deleteEventOption.path(id), {
        method: apiRoutes.deleteEventOption.method,
      }),

    reorderEventOptions: (eventId: string, kind: EventOptionKind, ids: readonly string[]) =>
      request<EventOptionsResponse>(apiRoutes.reorderEventOptions.path(eventId, kind), {
        method: apiRoutes.reorderEventOptions.method,
        body: orderBody(ids) satisfies EventOptionOrder,
        version: 'options',
      }),

    getEvents: (signal?: AbortSignal) => request<EventsResponse>(apiRoutes.getEvents.path(), { signal }),

    createEvent: (body: BodyOf<'createEvent'>) =>
      request<EventResponse>(apiRoutes.createEvent.path(), { method: apiRoutes.createEvent.method, body }),

    updateEvent: (id: string, body: BodyOf<'updateEvent'>) =>
      request<EventResponse>(apiRoutes.updateEvent.path(id), { method: apiRoutes.updateEvent.method, body }),

    updateWelcome: (id: string, body: BodyOf<'updateWelcome'>) =>
      request<EventResponse>(apiRoutes.updateWelcome.path(id), {
        method: apiRoutes.updateWelcome.method,
        body,
        version: 'active-event',
      }),

    getQuestions: (signal?: AbortSignal) =>
      request<FormQuestionsResponse>(apiRoutes.getQuestions.path(), { signal }),

    submitApplication: (body: BodyOf<'submitApplication'>) =>
      request<ApplicationResponse>(apiRoutes.submitApplication.path(), {
        method: apiRoutes.submitApplication.method,
        body,
      }),

    getInviteState: (token: string, signal?: AbortSignal) =>
      request<InviteState>(apiRoutes.getInviteState.path(token), { signal }),

    redeemInvite: (token: string, body: BodyOf<'redeemInvite'>) =>
      request<RedeemResponse>(apiRoutes.redeemInvite.path(token), {
        method: apiRoutes.redeemInvite.method,
        body,
      }),

    getMyBurns: (signal?: AbortSignal) => request<MyBurnsResponse>(apiRoutes.getMyBurns.path(), { signal }),

    adminAddAttendance: (eventId: string, body: BodyOf<'adminAddAttendance'>) =>
      request<AttendanceResponse>(apiRoutes.adminAddAttendance.path(eventId), {
        method: apiRoutes.adminAddAttendance.method,
        body,
      }),

    joinEvent: (eventId: string) =>
      request<AttendanceResponse>(apiRoutes.joinEvent.path(eventId), {
        method: apiRoutes.joinEvent.method,
      }),

    leaveEvent: (eventId: string) =>
      request<undefined>(apiRoutes.leaveEvent.path(eventId), { method: apiRoutes.leaveEvent.method }),
    donateMyPlace: (eventId: string) =>
      request<undefined>(apiRoutes.donateMyPlace.path(eventId), { method: apiRoutes.donateMyPlace.method }),

    transferMyPlace: (eventId: string, body: BodyOf<'transferMyPlace'>) =>
      request<undefined>(apiRoutes.transferMyPlace.path(eventId), {
        method: apiRoutes.transferMyPlace.method,
        body,
      }),

    getAllergyItems: (signal?: AbortSignal) =>
      request<AllergyItemsResponse>(apiRoutes.getAllergyItems.path(), { signal }),

    addAllergyItem: (body: BodyOf<'addAllergyItem'>) =>
      request<{ item: AllergyItem }>(apiRoutes.addAllergyItem.path(), {
        method: apiRoutes.addAllergyItem.method,
        body,
      }),

    updateAllergyItem: (id: string, body: BodyOf<'updateAllergyItem'>) =>
      request<{ item: AllergyItem }>(apiRoutes.updateAllergyItem.path(id), {
        method: apiRoutes.updateAllergyItem.method,
        body,
      }),

    deleteAllergyItem: (id: string) =>
      request<undefined>(apiRoutes.deleteAllergyItem.path(id), {
        method: apiRoutes.deleteAllergyItem.method,
      }),

    reorderAllergyItems: (ids: readonly string[]) =>
      request<AllergyItemsResponse>(apiRoutes.reorderAllergyItems.path(), {
        method: apiRoutes.reorderAllergyItems.method,
        body: orderBody(ids) satisfies BodyOf<'reorderAllergyItems'>,
      }),

    getMyProfile: (signal?: AbortSignal) =>
      request<ProfileResponse>(apiRoutes.getMyProfile.path(), { signal }),

    updateMyProfile: (body: BodyOf<'updateMyProfile'>) =>
      request<ProfileResponse>(apiRoutes.updateMyProfile.path(), {
        method: apiRoutes.updateMyProfile.method,
        body,
      }),

    updateMyStay: (eventId: string, body: BodyOf<'updateMyStay'>) =>
      request<AttendanceResponse>(apiRoutes.updateMyStay.path(eventId), {
        method: apiRoutes.updateMyStay.method,
        body,
      }),

    getActiveRoster: (signal?: AbortSignal) =>
      request<RosterResponse>(apiRoutes.getActiveRoster.path(), { signal }),

    getMembers: (eventId: string, signal?: AbortSignal) =>
      request<MemberRosterResponse>(apiRoutes.getMembers.path(eventId), { signal }),

    setPayment: (eventId: string, accountId: string, body: BodyOf<'setPayment'>) =>
      request<AttendanceResponse>(apiRoutes.setPayment.path(eventId, accountId), {
        method: apiRoutes.setPayment.method,
        body,
      }),

    remindUnpaid: (eventId: string, body: BodyOf<'remindUnpaid'>) =>
      request<PaymentReminderResponse>(apiRoutes.remindUnpaid.path(eventId), {
        method: apiRoutes.remindUnpaid.method,
        body,
      }),

    getApplications: (signal?: AbortSignal) =>
      request<ApplicationsResponse>(apiRoutes.getApplications.path(), { signal }),

    approveApplication: (id: string) =>
      request<ApplicationDecisionResponse>(apiRoutes.approveApplication.path(id), {
        method: apiRoutes.approveApplication.method,
      }),

    reissueInvite: (id: string) =>
      request<InviteResponse>(apiRoutes.reissueInvite.path(id), {
        method: apiRoutes.reissueInvite.method,
      }),

    rejectApplication: (id: string) =>
      request<ApplicationDecisionResponse>(apiRoutes.rejectApplication.path(id), {
        method: apiRoutes.rejectApplication.method,
      }),

    getPushKey: (signal?: AbortSignal) => request<PushKeyResponse>(apiRoutes.getPushKey.path(), { signal }),

    subscribeToPush: (body: BodyOf<'subscribeToPush'>) =>
      request<undefined>(apiRoutes.subscribeToPush.path(), {
        method: apiRoutes.subscribeToPush.method,
        body,
      }),

    unsubscribeFromPush: (endpoint: string) =>
      request<undefined>(apiRoutes.unsubscribeFromPush.path(), {
        method: apiRoutes.unsubscribeFromPush.method,
        body: { endpoint } satisfies BodyOf<'unsubscribeFromPush'>,
      }),

    getInvites: (signal?: AbortSignal) =>
      request<AdminInvitesResponse>(apiRoutes.getInvites.path(), { signal }),

    createInvite: (body: BodyOf<'createInvite'> = {}) =>
      request<InviteResponse>(apiRoutes.createInvite.path(), { method: apiRoutes.createInvite.method, body }),

    createGroupInvite: (body: BodyOf<'createGroupInvite'>) =>
      request<InviteResponse>(apiRoutes.createGroupInvite.path(), {
        method: apiRoutes.createGroupInvite.method,
        body,
      }),

    revokeInvite: (id: string) =>
      request<undefined>(apiRoutes.revokeInvite.path(id), { method: apiRoutes.revokeInvite.method }),

    addQuestion: (body: BodyOf<'addQuestion'>) =>
      request<FormQuestionResponse>(apiRoutes.addQuestion.path(), {
        method: apiRoutes.addQuestion.method,
        body,
      }),

    updateQuestion: (id: string, body: BodyOf<'updateQuestion'>) =>
      request<FormQuestionResponse>(apiRoutes.updateQuestion.path(id), {
        method: apiRoutes.updateQuestion.method,
        body,
      }),

    deleteQuestion: (id: string) =>
      request<undefined>(apiRoutes.deleteQuestion.path(id), { method: apiRoutes.deleteQuestion.method }),

    reorderQuestions: (ids: string[]) =>
      request<FormQuestionsResponse>(apiRoutes.reorderQuestions.path(), {
        method: apiRoutes.reorderQuestions.method,
        body: orderBody(ids) satisfies FormQuestionOrder,
      }),
  }
}

export type ApiClient = ReturnType<typeof createApiClient>
