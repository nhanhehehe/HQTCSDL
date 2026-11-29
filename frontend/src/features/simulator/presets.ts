import type { MetricCode, MetricStatus } from './types'

export type MetricDraft = { value: string; status: MetricStatus }
export type DraftMetrics = Record<MetricCode, MetricDraft>

export function normalMetrics(): DraftMetrics {
  return {
    temperature: { value: '28.5', status: 'OK' },
    airHumidity: { value: '75.24', status: 'OK' },
    pressure: { value: '1008.42', status: 'OK' },
    light: { value: '245.5', status: 'OK' },
    soilMoisture: { value: '48', status: 'OK' },
  }
}

export function createPreset(name: string, nowSeconds: number, replayAnchor?: number | null): {
  timeStatus: 'VALID' | 'UNKNOWN'
  tNode: string
  recvTime: string
  metrics: DraftMetrics
} {
  const metrics = normalMetrics()
  if (name === 'zero-error') {
    metrics.temperature.value = '0'
    metrics.light = { value: '', status: 'READ_ERROR' }
    metrics.soilMoisture = { value: '', status: 'INVALID_VALUE' }
  }
  if (name.startsWith('temperature:')) {
    metrics.temperature.value = name.slice('temperature:'.length)
  }
  let tNode = nowSeconds - (name === 'late' ? 30 : 2)
  if (name.startsWith('replay:')) {
    if (replayAnchor == null) throw new Error('Lưu mốc replay trước khi điền mẫu.')
    const offset = name === 'replay:later' ? 2 : name === 'replay:late' ? 1 : 0
    tNode = replayAnchor + offset
    metrics.temperature.value = name === 'replay:first' ? '25'
      : name === 'replay:later' ? '35' : '17'
  }
  return {
    timeStatus: name === 'unknown' ? 'UNKNOWN' : 'VALID',
    tNode: String(tNode),
    recvTime: String(nowSeconds),
    metrics,
  }
}
