import { api } from '../services/api'

// The browser's side of passkeys. The server speaks JSON with binary values as
// base64url; the conversion is done here, because the browsers' own one is
// missing in some of them and in several password managers.

type Json = Record<string, any>

const toBytes = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), character => character.charCodeAt(0))

const toText = (buffer: ArrayBuffer) =>
  btoa(Array.from(new Uint8Array(buffer), byte => String.fromCharCode(byte)).join(''))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const isAddress = (host: string) => host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)

/** Browsers offer passkeys only over https (or on localhost) and never at a bare IP address. */
export const passkeysPossible = () =>
  window.isSecureContext && 'PublicKeyCredential' in window && !isAddress(window.location.hostname)

const known = (list: Json[] | undefined): PublicKeyCredentialDescriptor[] =>
  (list ?? []).map(item => ({ type: 'public-key', transports: item.transports, id: toBytes(item.id) }))

function serialize(credential: PublicKeyCredential): Json {
  const answer = credential.response as AuthenticatorAttestationResponse & AuthenticatorAssertionResponse
  const response: Json = { clientDataJSON: toText(answer.clientDataJSON) }
  if (answer.attestationObject) {
    response.attestationObject = toText(answer.attestationObject)
    response.transports = answer.getTransports?.() ?? []
  } else {
    response.authenticatorData = toText(answer.authenticatorData)
    response.signature = toText(answer.signature)
    if (answer.userHandle) response.userHandle = toText(answer.userHandle)
  }
  return {
    id: credential.id, rawId: toText(credential.rawId), type: credential.type, response,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined, clientExtensionResults: {},
  }
}

/** Runs the browser's dialog. What it throws has a name but no text for people. */
async function ask(run: () => Promise<Credential | null>): Promise<Json> {
  try {
    const credential = await run()
    if (credential) return serialize(credential as PublicKeyCredential)
  } catch (failure: unknown) {
    const name = failure instanceof DOMException ? failure.name : ''
    if (name === 'InvalidStateError') throw new Error('error.passkey_exists')
    // Closed, timed out, or nothing suitable there: browsers do not tell which.
    if (name === 'NotAllowedError' || name === 'AbortError') throw new Error('error.passkey_cancelled')
    throw new Error('error.passkey_failed')
  }
  throw new Error('error.passkey_cancelled')
}

const get = (options: Json) => ask(() => navigator.credentials.get({
  publicKey: { ...options, challenge: toBytes(options.challenge), allowCredentials: known(options.allowCredentials) } as PublicKeyCredentialRequestOptions,
}))

/** Makes a passkey for the own account. Returns the recovery codes if it brought any. */
export async function addPasskey(name: string, password: string): Promise<string[]> {
  const options = (await api.passkeySetup(password)).data
  const credential = await ask(() => navigator.credentials.create({
    publicKey: {
      ...options, challenge: toBytes(options.challenge), excludeCredentials: known(options.excludeCredentials),
      user: { ...options.user, id: toBytes(options.user.id) },
    } as PublicKeyCredentialCreationOptions,
  }))
  return (await api.passkeyAdd({ name, credential })).data.recovery_codes
}

/** Signs in with nothing but a passkey. */
export async function signInWithPasskey(remember: boolean) {
  const { flow, options } = (await api.passkeyLoginOptions()).data
  return (await api.passkeyLogin({ flow, remember, credential: await get(options) })).data
}

/** Completes a sign-in with a passkey after the password. */
export async function confirmWithPasskey(pendingToken: string, remember: boolean) {
  const options = (await api.passkeyStepOptions(pendingToken)).data
  return (await api.passkeyVerify({ pending_token: pendingToken, remember, credential: await get(options) })).data
}

/** A first name for a new passkey: the device it is made on. */
export function deviceName(): string {
  const agent = navigator.userAgent
  const names: [RegExp, string][] = [
    [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X/, 'Mac'], [/CrOS/, 'Chromebook'], [/Linux/, 'Linux'],
  ]
  return names.find(([pattern]) => pattern.test(agent))?.[1] ?? ''
}
