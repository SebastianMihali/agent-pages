import type { AppConfig } from '../config'
import type { AppDatabase } from '../db'
import type { Principal } from '../errors'
import type { Settings } from '../settings'

export type Visibility = 'private' | 'public'

export type TextFileInput = Readonly<{ path: string; content: string }>
export type BinaryFileInput = Readonly<{
  path: string
  body: Uint8Array | AsyncIterable<Uint8Array>
  maximumBytes: number
}>
export type FileInput = TextFileInput | BinaryFileInput

export type SiteView = Readonly<{
  id: string
  name: string
  visibility: Visibility
  version: number
  revisionId: string
  subdomain: string | null
  url: string
  openUrl: string
  createdAt: string
  updatedAt: string
  expiresAt: string | null
  sizeBytes: number
  fileCount: number
  /** Whether visits are counted while the site is public. */
  analytics: boolean
}>

export type ManifestEntry = Readonly<{
  path: string
  sizeBytes: number
  contentType: string
  digest: string
}>

export type SiteOverview = Readonly<{
  activeSites: number
  publicSites: number
  privateSites: number
  fileCount: number
  sizeBytes: number
  historySizeBytes: number
  expiringSoon: number
  recentSites: readonly SiteView[]
  expiringSites: readonly SiteView[]
}>

export type RevisionView = Readonly<{
  revisionId: string
  active: boolean
  publishedVersion: number | null
  lastActivatedVersion: number | null
  createdAt: string
  lastActivatedAt: string
  sizeBytes: number
  fileCount: number
}>

export type RevisionHistory = Readonly<{
  site: SiteView
  historyLimit: number
  revisions: readonly RevisionView[]
}>

export type SiteFileView = Readonly<{
  site: SiteView
  file: ManifestEntry
  content: string | null
  unavailableReason: string | null
  maxEditableBytes: number
}>

export type MutationReceipt = Readonly<{
  operationId: string
  operationExpiresAt: string
}>

export type CreateResult = MutationReceipt & Readonly<{ site: SiteView }>
export type FileMutationResult = MutationReceipt & Readonly<{
  site: SiteView
  changedPaths: readonly string[]
  deletedPaths: readonly string[]
}>
export type SiteMutationResult = MutationReceipt & Readonly<{ site: SiteView }>
export type DeleteResult = MutationReceipt & Readonly<{
  siteId: string
  version: number
  deleted: true
  cleanupPending: boolean
}>

/** How a content host label maps to a site: serve it, send the visitor to its canonical origin, or nothing. */
export type ContentHost = Readonly<{ siteId: string }> | Readonly<{ redirectOrigin: string }>

export type OpenedFile = Readonly<{
  path: string
  revisionId: string
  digest: string
  sizeBytes: number
  contentType: string
  body: ReadableStream<Uint8Array>
}>

export interface RevisionLease {
  readonly site: Readonly<{
    id: string
    ownerId: string
    visibility: Visibility
    visibilityGeneration: number
    analytics: boolean
    expiresAt: Date | null
  }>
  readonly revisionId: string
  readonly manifest: readonly ManifestEntry[]
  open(path: string): Promise<OpenedFile>
  release(): Promise<void>
}

export interface SiteModule {
  listRevisions(principal: Principal, query: Readonly<{ siteId: string }>): Promise<RevisionHistory>
  restoreRevision(principal: Principal, command: Readonly<{
    operationId: string; siteId: string; expectedVersion: number; revisionId: string
  }>): Promise<SiteMutationResult>
  getOverview(principal: Principal): Promise<SiteOverview>
  editFile(principal: Principal, command: Readonly<{
    operationId: string; siteId: string; expectedVersion: number; path: string; content: string
  }>): Promise<FileMutationResult>
  exportSite(principal: Principal, siteId: string, signal?: AbortSignal): Promise<Readonly<{
    revisionId: string
    body: ReadableStream<Uint8Array>
  }>>
  createSite(principal: Principal, command: Readonly<{
    operationId: string
    name: string
    files: readonly FileInput[]
    maximumUploadBytes?: number
    expiresInSeconds?: number | null
    analytics?: boolean
    subdomain?: string | null
  }>): Promise<CreateResult>
  listSites(principal: Principal, query?: Readonly<{ cursor?: string; limit?: number }>): Promise<Readonly<{
    sites: readonly SiteView[]
    cursor: string | null
  }>>
  getSite(principal: Principal, siteId: string): Promise<SiteView>
  writeFiles(principal: Principal, command: Readonly<{
    operationId: string
    siteId: string
    expectedVersion: number
    files: readonly FileInput[]
    maximumUploadBytes?: number
  }>): Promise<FileMutationResult>
  deleteFiles(principal: Principal, command: Readonly<{
    operationId: string
    siteId: string
    expectedVersion: number
    paths: readonly string[]
  }>): Promise<FileMutationResult>
  setVisibility(principal: Principal, command: Readonly<{
    operationId: string
    siteId: string
    expectedVersion: number
    visibility: Visibility
  }>): Promise<SiteMutationResult>
  setAnalytics(principal: Principal, command: Readonly<{
    operationId: string
    siteId: string
    expectedVersion: number
    analytics: boolean
  }>): Promise<SiteMutationResult>
  setExpiration(principal: Principal, command: Readonly<{
    operationId: string
    siteId: string
    expectedVersion: number
    expiresInSeconds: number | null
  }>): Promise<SiteMutationResult>
  setSubdomain(principal: Principal, command: Readonly<{
    operationId: string
    siteId: string
    expectedVersion: number
    subdomain: string | null
  }>): Promise<SiteMutationResult>
  deleteSite(principal: Principal, command: Readonly<{
    operationId: string
    siteId: string
    expectedVersion: number
  }>): Promise<DeleteResult>
  listFiles(principal: Principal, query: Readonly<{
    siteId: string
    revisionId?: string
    cursor?: string
    limit?: number
  }>): Promise<Readonly<{
    revisionId: string
    files: readonly ManifestEntry[]
    cursor: string | null
  }>>
  openCurrentFile(principal: Principal, query: Readonly<{
    siteId: string
    path: string
  }>): Promise<Readonly<{ site: SiteView; file: OpenedFile }>>
  openOwnedFile(principal: Principal, query: Readonly<{
    siteId: string
    path: string
    revisionId?: string
  }>): Promise<OpenedFile>
  resolveContentHost(label: string): Promise<ContentHost | null>
  acquireActiveRevision(siteId: string, now?: Date): Promise<RevisionLease>
  recover(): Promise<void>
  runCleanup(now?: Date): Promise<Readonly<{ removedRevisions: number; removedSites: number }>>
  close(): Promise<void>
}

export type SiteModuleFaultPoint = 'before-revision-file-copy' | 'after-stage' | 'after-finalize' | 'after-commit' | 'after-list-lease' | 'before-restore-commit'
export type SiteModuleOptions = Readonly<{
  now?: () => Date
  /** Owner defaults for new sites; read from the same database when omitted. */
  settings?: Settings
  fault?: (point: SiteModuleFaultPoint) => void | Promise<void>
}>

export { createSiteModule } from './site-module'
export type { AppConfig, AppDatabase }
