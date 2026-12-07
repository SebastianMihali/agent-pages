export type AuditEvent =
  | { event: 'login_succeeded'; ownerId: string }
  | { event: 'login_rejected' | 'login_rate_limited' }
  | { event: 'key_created' | 'key_revoked'; ownerId: string; keyId: string }
  | { event: 'site_visibility_changed'; ownerId: string; siteId: string; operationId: string; visibility: 'private' | 'public' }
  | { event: 'site_analytics_changed'; ownerId: string; siteId: string; operationId: string; analytics: boolean }
  | { event: 'site_deleted'; ownerId: string; siteId: string; operationId: string }
  | { event: 'privacy_policy_changed'; ownerId: string; configured: boolean }
  | { event: 'site_revision_restored'; ownerId: string; siteId: string; operationId: string; fromRevisionId: string; toRevisionId: string; version: number }

const safeId = (value: string) => /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : '[invalid]'

export function audit(input: AuditEvent): void {
  // Project fields explicitly: structurally typed callers can carry additional secrets.
  const record: Record<string, string> = { event: input.event }
  switch (input.event) {
    case 'login_succeeded':
      record.ownerId = safeId(input.ownerId)
      break
    case 'key_created':
    case 'key_revoked':
      record.ownerId = safeId(input.ownerId)
      record.keyId = safeId(input.keyId)
      break
    case 'privacy_policy_changed':
      record.ownerId = safeId(input.ownerId)
      record.configured = input.configured === true ? 'true' : 'false'
      break
    case 'site_visibility_changed':
    case 'site_analytics_changed':
    case 'site_deleted':
    case 'site_revision_restored':
      record.ownerId = safeId(input.ownerId)
      record.siteId = safeId(input.siteId)
      record.operationId = safeId(input.operationId)
      if (input.event === 'site_visibility_changed') record.visibility = input.visibility === 'public' ? 'public' : 'private'
      if (input.event === 'site_analytics_changed') record.analytics = input.analytics === true ? 'true' : 'false'
      if (input.event === 'site_revision_restored') {
        record.fromRevisionId = safeId(input.fromRevisionId)
        record.toRevisionId = safeId(input.toRevisionId)
        record.version = String(input.version)
      }
      break
    case 'login_rejected':
    case 'login_rate_limited':
      break
    default:
      return
  }
  try {
    console.info(JSON.stringify(record))
  } catch {
    // A failed log sink must not make a committed mutation appear to have failed.
  }
}
