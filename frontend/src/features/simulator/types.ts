export type SimulatorCapabilities = {
  enabled: boolean
  reason: 'READY' | 'FLAG_DISABLED' | 'WRONG_ENV' | 'DB_MISMATCH' | 'SCHEMA_MISMATCH'
  database_name: string | null
  schema_revision: string | null
  dataset_generation: string
  monitoring: 'disabled' | 'starting' | 'running' | 'lock_unavailable' | 'schema_missing' | 'dead'
}

export type WorkspaceSummary = {
  id: string
  name: string
  farm_id: string
  gateway_id: string
  gateway_code: string
  owner_admin_id: string
  dataset_generation: string
  stale: boolean
  created_at: string
  updated_at: string
  counts: { pending: number; quarantine: number; released: number }
}

export type WorkspaceDetail = WorkspaceSummary & {
  pending: unknown[]
  quarantine: unknown[]
  released: unknown[]
  latest_operation: unknown | null
  checks: unknown[]
}
