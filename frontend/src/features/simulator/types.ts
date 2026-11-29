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
  latest_operation: SendOperation | null
  checks: ScenarioCheck[]
  timeline: {
    replay_anchor_epoch: number | null
    timeout_started_at: string | null
    timeout_wait_seconds: number | null
  }
}

export type SendOperation = {
  id: string
  workspace_id: string
  state: 'IN_FLIGHT' | 'COMPLETED' | 'UNCERTAIN'
  created_at: string
  finished_at: string | null
  sent_entry_ids: string[]
  http_status: number | null
  sent_count: number
  released: number
  kept_pending: number
  quarantined: number
  error_code: string | null
  retry_after_seconds: number | null
  records: {
    entry_id: string; index: number; status: string | null
    action: 'RELEASE' | 'RETRY' | 'QUARANTINE'; reason: string | null
  }[]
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

export type ScenarioLink = { label: string; href: string }
export type ScenarioStep = {
  id: string; title: string; action: string; expected: string; links: ScenarioLink[]
  preset?: string
}
export type Scenario = {
  id: string; title: string; preparation: string; steps: ScenarioStep[]
}
export type ScenarioCheck = {
  scenario_id: string; step_id: string
  status: 'PASS' | 'FAIL' | 'NOT_RUN'
  note: string; updated_at: string
}
