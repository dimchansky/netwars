/**
 * TURN credential broker client (POST -> { iceServers }).
 * Matches the pattern from @dimchansky/meshpost/examples/playground/app.js.
 * Never hardcodes secrets; supports Origin-allowlisted brokers and optional Bearer access keys.
 */

const ICE_URL_PATTERN = /^(stuns?|turns?):/i

export function validateTurnUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('TURN broker URL must be a valid https:// URL')
  }
  const isLocal =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  if (parsed.protocol !== 'https:' && !isLocal) {
    throw new Error('TURN broker URL must use https:// (or http://localhost for local testing)')
  }
  if (parsed.username || parsed.password) {
    throw new Error('TURN broker URL must not include embedded credentials')
  }
  return parsed.toString()
}

export function sanitizeIceServers(raw: unknown): RTCIceServer[] {
  if (!Array.isArray(raw)) return []
  const valid: RTCIceServer[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const rawUrls = Array.isArray(entry.urls) ? entry.urls : [entry.urls]
    const urls = rawUrls.filter(
      (u): u is string => typeof u === 'string' && ICE_URL_PATTERN.test(u.trim())
    )
    if (urls.length === 0) continue

    const server: RTCIceServer = { urls: urls.length === 1 ? urls[0]! : urls }
    if (typeof entry.username === 'string' && entry.username.length > 0) {
      server.username = entry.username
    }
    if (typeof entry.credential === 'string' && entry.credential.length > 0) {
      server.credential = entry.credential
    }
    valid.push(server)
    if (valid.length >= 16) break
  }
  return valid
}

export async function fetchTurnConfig(
  rawUrl: string,
  accessKey?: string,
  signal?: AbortSignal
): Promise<RTCIceServer[]> {
  const url = validateTurnUrl(rawUrl)
  const headers: Record<string, string> = {}
  if (accessKey && accessKey.trim().length > 0) {
    headers.Authorization = `Bearer ${accessKey.trim()}`
  }

  const response = await fetch(url, { method: 'POST', headers, signal })
  if (response.status === 401) throw new Error('TURN access key rejected (401)')
  if (response.status === 403) throw new Error('TURN broker rejected this origin (403)')
  if (!response.ok) throw new Error(`TURN broker failed with HTTP ${response.status}`)

  let data: unknown
  try {
    data = await response.json()
  } catch {
    throw new Error('TURN broker returned invalid JSON')
  }

  const servers = sanitizeIceServers((data as { iceServers?: unknown } | null)?.iceServers)
  if (servers.length === 0) {
    throw new Error('TURN broker returned no valid ICE servers')
  }
  return servers
}
