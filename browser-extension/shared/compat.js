/**
 * One name for the extension APIs in every browser: Firefox has `browser`,
 * Chrome has `chrome`, and in Manifest V3 both return promises. Assigned rather
 * than declared, because in Firefox the name already exists.
 */
if (typeof globalThis.browser === 'undefined' && typeof globalThis.chrome !== 'undefined') {
  globalThis.browser = globalThis.chrome
}

/**
 * Reloading the extension leaves the scripts already injected into open tabs
 * running with nothing behind them; Chrome drops runtime.id and every later call
 * throws into the page's console. Such a script cannot repair itself, so the
 * helpers below fail quietly and get out of the way.
 */
function extensionGone() {
  try {
    return !browser || !browser.runtime || !browser.runtime.id
  } catch (failure) {
    return true
  }
}

async function sendToExtension(message) {
  if (extensionGone()) return null
  try {
    return await browser.runtime.sendMessage(message)
  } catch (failure) {
    return null
  }
}

function listenToExtension(listener) {
  if (extensionGone()) return
  try {
    browser.runtime.onMessage.addListener(listener)
  } catch (failure) {
    // Nothing to listen to any more.
  }
}

function stopListeningToExtension(listener) {
  if (extensionGone()) return
  try {
    browser.runtime.onMessage.removeListener(listener)
  } catch (failure) {
    // As above.
  }
}

/**
 * Whether the API key would leave the home network readable: over http, to
 * anything but this computer, a private address or a name only a local network
 * has. The server refuses such a request, but by then the key has been sent.
 */
function needsHttps(instanceUrl) {
  let address
  try {
    address = new URL(instanceUrl)
  } catch (failure) {
    return false
  }
  if (address.protocol !== 'http:') return false
  // Already normalised by URL: "http://2130706433" reads 127.0.0.1 here.
  const host = address.hostname.toLowerCase().replace(/\.$/, '')
  if (host.startsWith('[')) return !/^\[(::1\]|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(host)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return !/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  }
  if (!host.includes('.')) return false
  return !/\.(localhost|local|lan|internal|home\.arpa|fritz\.box)$/.test(host)
}

const HTTPS_NEEDED = 'This address needs https://. Over http:// anyone on the way could read the API key; '
  + 'that is only allowed on this computer and in your home network.'
