import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, mutationHeaders, requestJson } from '../../api/client'
import { StateBanner } from '../../components/StateBanner'
import { useAuth } from '../auth/AuthProvider'
import type { MeasurementRecord, MetricCode, MetricStatus, QueueEntry, WorkspaceDetail } from './types'

const metricFields: { code: MetricCode; label: string; unit: string }[] = [
  { code: 'temperature', label: 'Nhiệt độ', unit: '°C' },
  { code: 'airHumidity', label: 'Độ ẩm không khí', unit: '%' },
  { code: 'pressure', label: 'Áp suất', unit: 'hPa' },
  { code: 'light', label: 'Ánh sáng', unit: 'lx' },
  { code: 'soilMoisture', label: 'Độ ẩm đất', unit: '%' },
]

type MetricDraft = { value: string; status: MetricStatus }
type DraftMetrics = Record<MetricCode, MetricDraft>

function normalMetrics(): DraftMetrics {
  return {
    temperature: { value: '28.5', status: 'OK' },
    airHumidity: { value: '75.24', status: 'OK' },
    pressure: { value: '1008.42', status: 'OK' },
    light: { value: '245.5', status: 'OK' },
    soilMoisture: { value: '48', status: 'OK' },
  }
}

function integer(raw: string, minimum: number, maximum: number, label: string): number {
  const value = Number(raw)
  if (!raw.trim() || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} phải là số nguyên hợp lệ.`)
  }
  return value
}

function numeric(raw: string, label: string): number {
  const value = Number(raw)
  if (!raw.trim() || !Number.isFinite(value)) throw new Error(`${label} phải là số hữu hạn.`)
  return value
}

export function RecordComposer({
  workspace, nodes, onChanged,
}: {
  workspace: WorkspaceDetail
  nodes: { id: string; device_id: string; name: string }[]
  onChanged: () => Promise<void>
}) {
  const auth = useAuth()
  const [advanced, setAdvanced] = useState(false)
  const [deviceId, setDeviceId] = useState(nodes[0]?.device_id ?? '')
  const [bootId, setBootId] = useState(String(Date.now()))
  const [seq, setSeq] = useState('1')
  const [recvTime, setRecvTime] = useState(String(Math.floor(Date.now() / 1000)))
  const [tNode, setTNode] = useState(String(Math.floor(Date.now() / 1000) - 2))
  const [timeStatus, setTimeStatus] = useState<'VALID' | 'UNKNOWN'>('VALID')
  const [rssi, setRssi] = useState('-85')
  const [priority, setPriority] = useState<'online' | 'backlog'>('online')
  const [metrics, setMetrics] = useState<DraftMetrics>(normalMetrics)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => () => controller.current?.abort(), [])

  function choosePreset(preset: string) {
    const now = Math.floor(Date.now() / 1000)
    setRecvTime(String(now))
    setTNode(String(now - 2))
    setTimeStatus(preset === 'unknown' ? 'UNKNOWN' : 'VALID')
    const next = normalMetrics()
    if (preset === 'zero-error') {
      next.temperature.value = '0'
      next.light = { value: '', status: 'READ_ERROR' }
      next.soilMoisture = { value: '', status: 'INVALID_VALUE' }
    }
    setMetrics(next)
    setMessage('Mẫu đã điền vào bản nháp. Kiểm tra rồi bấm Thêm vào queue.')
  }

  function setMetric(code: MetricCode, patch: Partial<MetricDraft>) {
    setMetrics(current => ({ ...current, [code]: { ...current[code], ...patch } }))
  }

  function buildRecord(): MeasurementRecord {
    const measurementValues = {} as MeasurementRecord['measurements']
    for (const { code, label } of metricFields) {
      const item = metrics[code]
      measurementValues[code] = {
        status: item.status,
        value: item.status === 'OK' ? numeric(item.value, label) : null,
      }
    }
    return {
      device_id: deviceId.trim(),
      boot_id: integer(bootId, 0, Number.MAX_SAFE_INTEGER, 'boot_id'),
      seq: integer(seq, 1, Number.MAX_SAFE_INTEGER, 'seq'),
      t_node: timeStatus === 'VALID' ? integer(tNode, 0, 253402300799, 't_node') : null,
      time_status: timeStatus,
      recv_time: integer(recvTime, 0, 253402300799, 'recv_time'),
      rssi: rssi.trim() ? numeric(rssi, 'RSSI') : null,
      measurements: measurementValues,
    }
  }

  async function enqueue(event: FormEvent) {
    event.preventDefault()
    if (!auth.session || !auth.canWrite() || workspace.stale || busy) return
    let record: MeasurementRecord
    try {
      record = buildRecord()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Bản nháp không hợp lệ.')
      return
    }
    const active = new AbortController()
    controller.current = active
    setBusy(true)
    setMessage('')
    try {
      await requestJson<QueueEntry>(`/api/v1/simulator/workspaces/${workspace.id}/records`, {
        method: 'POST', headers: mutationHeaders(auth.session.csrf_token),
        body: JSON.stringify({ record, priority }), signal: active.signal,
      })
      if (active.signal.aborted) return
      setSeq(String(Number(seq) + 1))
      try {
        await onChanged()
        setMessage('Đã lưu bản đo vào queue. Bản nháp vẫn giữ nguyên để bạn kiểm tra lượt tiếp theo.')
      } catch {
        setMessage('Đã thêm bản đo, nhưng chưa tải lại được queue. Hãy tải lại trang để đối chiếu.')
      }
    } catch (error) {
      if (!active.signal.aborted) {
        setMessage(error instanceof ApiError ? error.message
          : 'Chưa xác nhận được kết quả thêm queue. Hãy tải lại workspace trước khi thử lại.')
        try { await onChanged() } catch { /* Giữ thông báo chưa xác nhận; không thêm lại tự động. */ }
      }
    } finally {
      if (!active.signal.aborted) setBusy(false)
    }
  }

  return (
    <section className="card stack" aria-label="Soạn bản đo">
      <h2>Bản đo mới</h2>
      <p className="muted">Năm đại lượng luôn theo đúng thứ tự ingestion. Mẫu nhanh chỉ điền bản nháp; Backend quyết định ACK2 khi gửi.</p>
      {message && <StateBanner tone="info" message={message} />}
      <div className="row">
        <button type="button" className="btn-secondary" onClick={() => choosePreset('normal')}>Mẫu bình thường</button>
        <button type="button" className="btn-secondary" onClick={() => choosePreset('zero-error')}>Mẫu 0 và lỗi cảm biến</button>
        <button type="button" className="btn-secondary" onClick={() => choosePreset('unknown')}>Mẫu UNKNOWN</button>
      </div>
      <form className="stack" onSubmit={event => void enqueue(event)}>
        <div className="simulator-form-grid">
          <label>Node
            {!advanced ? (
              <select value={deviceId} onChange={event => setDeviceId(event.target.value)}>
                <option value="">Chọn Node đã ghép</option>
                {nodes.map(node => <option key={node.id} value={node.device_id}>{node.device_id} · {node.name}</option>)}
              </select>
            ) : <input value={deviceId} maxLength={128} onChange={event => setDeviceId(event.target.value)} placeholder="Mã Node chưa ghép hoặc sai nguồn" />}
          </label>
          <label className="row">Chế độ nâng cao
            <input type="checkbox" checked={advanced} onChange={event => setAdvanced(event.target.checked)} />
          </label>
          <label>boot_id<input type="number" min="0" value={bootId} onChange={event => setBootId(event.target.value)} /></label>
          <label>seq<input type="number" min="1" value={seq} onChange={event => setSeq(event.target.value)} /></label>
          <label>Giờ Gateway nhận (Unix giây)<input type="number" min="0" value={recvTime} onChange={event => setRecvTime(event.target.value)} /></label>
          <label>Trạng thái giờ đo
            <select value={timeStatus} onChange={event => setTimeStatus(event.target.value as 'VALID' | 'UNKNOWN')}>
              <option value="VALID">VALID</option><option value="UNKNOWN">UNKNOWN</option>
            </select>
          </label>
          <label>Giờ Node đo (Unix giây)<input type="number" min="0" value={tNode} disabled={timeStatus === 'UNKNOWN'} onChange={event => setTNode(event.target.value)} /></label>
          <label>RSSI (để trống nếu không có)<input type="number" step="any" value={rssi} onChange={event => setRssi(event.target.value)} /></label>
        </div>
        <div className="stack-sm">
          {metricFields.map(({ code, label, unit }) => (
            <div className="simulator-metric-row" key={code}>
              <strong>{label} ({unit})</strong>
              <select aria-label={`${label} trạng thái`} value={metrics[code].status}
                onChange={event => setMetric(code, { status: event.target.value as MetricStatus })}>
                <option value="OK">OK</option>
                <option value="READ_ERROR">READ_ERROR</option>
                <option value="INVALID_VALUE">INVALID_VALUE</option>
              </select>
              <input aria-label={`${label} giá trị`} type="number" step="any" value={metrics[code].value}
                disabled={metrics[code].status !== 'OK'}
                onChange={event => setMetric(code, { value: event.target.value })} />
            </div>
          ))}
        </div>
        <div className="row">
          <label>Ưu tiên
            <select value={priority} onChange={event => setPriority(event.target.value as 'online' | 'backlog')}>
              <option value="online">Online</option><option value="backlog">Backlog</option>
            </select>
          </label>
          <button type="submit" className="btn-primary" disabled={busy || workspace.stale || !auth.canWrite() || !deviceId.trim()}>
            {busy ? 'Đang lưu…' : 'Thêm vào queue'}
          </button>
        </div>
      </form>
    </section>
  )
}
