/**
 * What a trip to the single sign-on provider ended with.
 *
 * The server sends the browser back with the outcome in the address. It is read
 * once, when the app loads, and taken out again, so that neither a reload nor a
 * bookmark repeats it.
 */
export interface SsoReturn {
  /** Signed in; "remember" when the session outlives the browser. */
  signedIn: '' | 'session' | 'remember'
  /** The provider is satisfied, and the own second factor is still to come. */
  secondFactor: boolean
  /** The own account has just been connected. */
  linked: boolean
  /** An i18n key, or "". Anything else in the address is not shown: a link could
   *  otherwise put words of its choice on the sign-in page. */
  error: string
}

function take(): SsoReturn {
  const address = new URL(window.location.href)
  const outcome = address.searchParams.get('sso')
  const error = address.searchParams.get('sso_error')
  if (outcome !== null || error !== null) {
    address.searchParams.delete('sso')
    address.searchParams.delete('sso_error')
    history.replaceState(history.state, '', address.pathname + address.search + address.hash)
  }
  return {
    signedIn: outcome === 'session' || outcome === 'remember' ? outcome : '',
    secondFactor: outcome === 'second_factor',
    linked: outcome === 'linked',
    error: error === null ? '' : /^error\.[a-z_]+$/.test(error) ? error : 'error.sso_failed',
  }
}

export const ssoReturn = take()
