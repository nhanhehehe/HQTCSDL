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
  pending: QueueEntry[]
  quarantine: QueueEntry[]
  released: QueueEntry[]
  latest_operation: unknown | null
  checks: unknown[]
}

export type MetricCode = 'temperature' | 'airHumidity' | 'pressure' | 'light' | 'soilMoisture'
export type MetricStatus = 'OK' | 'READ_ERROR' | 'INVALID_VALUE'
export type MeasurementRecord = {
  device_id: string
  boot_id: number
  seq: number
  t_node: number | null
  time_status: 'VALID' | 'UNKNOWN'
  recv_time: number
  rssi: number | null
  measurements: Record<MetricCode, { value: number | null; status: MetricStatus }>
}

export type QueueEntry = {
  entry_id: string
  priority: 'online' | 'backlog'
  record: MeasurementRecord
  attempts: number
  state: 'pending' | 'quarantine' | 'released'
  reason?: string
  created_at: string
}
