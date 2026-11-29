// Who is signed in, and the courses they are seated in.
//
// A browser signs in with a session cookie it cannot read, so "am I signed
// in" is answered by asking Core who the caller is (me.get). People sign in
// with a password, single sign-on or an invitation; API tokens are for
// agents, which do not use the browser. A tab that an earlier version of the
// page signed in with a pasted API token still holds it: the token is
// forgotten, never sent, and the tab starts signed out (forgetPastedToken).
//
// Everything else the page holds (the open course, the seat's permissions,
// names and look-ups cached by the views) belongs to one caller. When the
// caller goes, the course store is dropped here; and since views keep caches
// of their own, the next sign-in in this tab starts the page again from
// nothing (see startsAfresh and LoginView).
//
// Someone whose password someone else set (an instructor's reset of a
// student's, member.reset_password) is signed in but may do nothing until
// they have set their own: Core refuses every other call, me.get included
// (password_change_required). Such a caller is 'mustChangePassword', and the
// router takes them to the page that sets it.
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  acceptInvite,
  ApiError,
  forgetPastedToken,
  isPasswordChangeRequired,
  joinRegister,
  login,
  logout as apiLogout,
  read,
  type JoinRegistration,
  type Joined,
} from '@/api/http'
import { forgetRuntimeAssertion } from '@/api/runtime'
import type { Me, Membership } from '@/api/types'
import { setSchoolTimeZone } from '@/utils/schoolTime'
import { useCourseStore } from './course'

export type SessionStatus = 'unknown' | 'signedIn' | 'signedOut' | 'mustChangePassword'

/**
 * Where earlier versions of the administration pages kept, in this browser,
 * each administrator's actors seen recently, before Core had a list of
 * actors. Nothing writes there now; what those versions left is still
 * deleted when the caller goes.
 */
const RECENT_ACTORS_PREFIX = 'aishie.admin.recentActors.'
/**
 * Where earlier versions of the chat kept, in this browser, what each caller
 * had read, before Core kept it (conversation.mark_read). Nothing writes
 * there now; what those versions left is deleted when the caller goes, as
 * above.
 */
const CHAT_MEMORY_PREFIX = 'aishie.chat.'

export const useSessionStore = defineStore('session', () => {
  const me = ref<Me | null>(null)
  const memberships = ref<Membership[]>([])
  const documentTranscription = ref(false)
  // A pasted token found in this tab: signed out, without asking Core.
  const status = ref<SessionStatus>(forgetPastedToken() ? 'signedOut' : 'unknown')
  let loading: Promise<void> | null = null
  /** Whether this page has held a caller who has since gone. */
  let heldCaller = false

  const isRoot = computed(() => me.value?.platform_role === 'root')
  const isAdmin = computed(() => me.value?.platform_role === 'root' || me.value?.platform_role === 'admin')
  /**
   * The departments the caller is appointed to administer (me.get). They
   * administer every department beneath each as well; department.list_tree
   * says which. Absent from a Core from before departments had
   * administrators, and for everyone who administers nothing.
   */
  const administers = computed(() => me.value?.administers ?? [])
  /** Appointed to administer at least one department (and so everything beneath it). */
  const isDeptAdmin = computed(() => administers.value.length > 0)
  /** Sees the administration pages: a platform administrator, or a department administrator. */
  const canAdminister = computed(() => isAdmin.value || isDeptAdmin.value)
  const liveMemberships = computed(() => memberships.value.filter((m) => m.status !== 'removed'))

  async function load(): Promise<void> {
    try {
      me.value = await read('me.get', {})
      documentTranscription.value = Boolean(me.value.document_transcription)
      setSchoolTimeZone(me.value.time_zone)
      status.value = 'signedIn'
      await loadMemberships()
    } catch (e) {
      if (e instanceof ApiError && e.isUnauthenticated) {
        clear()
        return
      }
      // Signed in, with a password someone else set: nothing but setting
      // one's own is let through, who they are included.
      if (isPasswordChangeRequired(e)) {
        requirePasswordChange()
        return
      }
      throw e
    }
  }

  /**
   * Core has said the caller must set a password of their own before
   * anything else (at sign-in, or refusing a call). What was held of them
   * goes, as nothing else may be asked until then.
   */
  function requirePasswordChange() {
    forgetCaller()
    status.value = 'mustChangePassword'
  }

  /** The caller has set their own password: who they are is asked again. */
  async function passwordChanged(): Promise<void> {
    status.value = 'unknown'
    await ensure()
  }

  /** Establishes the session once; later calls wait for the same answer. */
  function ensure(): Promise<void> {
    if (status.value !== 'unknown') return Promise.resolve()
    if (!loading) loading = load().finally(() => (loading = null))
    return loading
  }

  /** Bumped when the caller goes: memberships asked for before then are not theirs. */
  let generation = 0
  let membershipsAt = 0
  let membershipsLoading: Promise<void> | null = null

  /**
   * Reads the caller's seats (and what each may do now). With maxAgeMs, a
   * list read no longer ago than that, or one being read, is taken as it is.
   */
  function loadMemberships(opts: { maxAgeMs?: number } = {}): Promise<void> {
    if (opts.maxAgeMs !== undefined) {
      if (membershipsLoading) return membershipsLoading
      if (membershipsAt && Date.now() - membershipsAt <= opts.maxAgeMs) return Promise.resolve()
    }
    const g = generation
    const p = read('me.memberships', {})
      .then((out) => {
        if (g !== generation) return
        memberships.value = out.memberships ?? []
        membershipsAt = Date.now()
      })
      .finally(() => {
        if (membershipsLoading === p) membershipsLoading = null
      })
    membershipsLoading = p
    return p
  }

  function membershipFor(courseId: string): Membership | undefined {
    return memberships.value.find((m) => m.course_id === courseId && m.status !== 'removed')
  }

  /**
   * Signs in with a name (an email, or a login ID where Core takes one:
   * asLogin) and a password. Resolves with whether the person must set a
   * password of their own before anything else, which the sign-in said.
   */
  async function signInWithPassword(
    name: string,
    password: string,
    opts: { asLogin?: boolean } = {},
  ): Promise<{ passwordChangeRequired: boolean }> {
    forgetCaller()
    const out = await login(name, password, opts)
    if (out?.password_change_required) {
      requirePasswordChange()
      return { passwordChangeRequired: true }
    }
    status.value = 'unknown'
    await ensure()
    // A Core that says so only by refusing who they are (me.get).
    return { passwordChangeRequired: (status.value as SessionStatus) === 'mustChangePassword' }
  }

  /**
   * Takes up an invitation: sets the invited person's password and signs this
   * browser in as them. Nothing is dropped until Core has said yes, so that
   * whoever was signed in here still is when the invitation is refused. The
   * email they sign in with from now on comes back. Once Core has said yes
   * the invitation is used up, so failing to read who they are afterwards is
   * not a failure here: the next page asks again.
   */
  async function signInWithInvite(
    token: string,
    password: string,
  ): Promise<{ email: string | null; loginId: string | null }> {
    const out = await acceptInvite(token, password)
    forgetCaller()
    status.value = 'unknown'
    await ensure().catch(() => undefined)
    return { email: out.email ?? null, loginId: out.login_id ?? null }
  }

  /**
   * Creates a person through a course's invite link, and signs this browser
   * in as them: Core makes the account, seats it as a student and starts
   * its session, all at once. As with an invitation, nothing is dropped
   * until Core has said yes, and failing to read who they are afterwards is
   * not a failure here. The seat they were given comes back.
   */
  async function registerThroughJoinLink(token: string, form: JoinRegistration): Promise<Joined> {
    const out = await joinRegister(token, form)
    forgetCaller()
    status.value = 'unknown'
    await ensure().catch(() => undefined)
    return { course_id: out.course_id, member_id: out.member_id }
  }

  async function signOut() {
    try {
      await apiLogout()
    } finally {
      clear()
    }
  }

  /** Forgets everything about the caller, as when Core says the session is over. */
  function clear() {
    forgetCaller()
    status.value = 'signedOut'
  }

  /**
   * Drops the lists kept in this browser for one caller, so that none
   * outlives them: the actors seen recently that earlier versions of the
   * administration pages kept (RECENT_ACTORS_PREFIX), and what earlier
   * versions of the chat kept of what they had read (CHAT_MEMORY_PREFIX).
   */
  function forgetStoredLists() {
    try {
      const doomed: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith(RECENT_ACTORS_PREFIX) || key?.startsWith(CHAT_MEMORY_PREFIX)) doomed.push(key)
      }
      for (const key of doomed) localStorage.removeItem(key)
    } catch {
      /* no storage: nothing was kept */
    }
  }

  /**
   * Drops what this store, the course store and this browser hold for the
   * caller: on signing out, when the session ends, and whenever someone else
   * signs in here, by any way in. That includes the assertion of who they
   * are that the agent runtime is called with, which would otherwise work
   * for its last few minutes for whoever came next.
   */
  function forgetCaller() {
    if (me.value) heldCaller = true
    me.value = null
    documentTranscription.value = false
    setSchoolTimeZone(undefined)
    memberships.value = []
    generation++
    membershipsAt = 0
    membershipsLoading = null
    useCourseStore().close()
    forgetStoredLists()
    forgetRuntimeAssertion()
  }

  /**
   * Whether the page should be loaded again once someone signs in: it has
   * held another caller, and views keep caches (names, look-ups, the event
   * feed's) that only a fresh page is sure to be rid of.
   */
  function startsAfresh(): boolean {
    return heldCaller
  }

  /** Refreshes `me.get` for an active session without clearing course state. */
  async function refreshMe(): Promise<void> {
    me.value = await read('me.get', {})
    documentTranscription.value = Boolean(me.value.document_transcription)
    setSchoolTimeZone(me.value.time_zone)
  }

  return {
    me,
    memberships,
    liveMemberships,
    documentTranscription,
    status,
    isRoot,
    isAdmin,
    administers,
    isDeptAdmin,
    canAdminister,
    ensure,
    load,
    refreshMe,
    loadMemberships,
    membershipFor,
    signInWithPassword,
    requirePasswordChange,
    passwordChanged,
    signInWithInvite,
    registerThroughJoinLink,
    signOut,
    clear,
    startsAfresh,
  }
})
