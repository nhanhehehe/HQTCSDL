import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, mutationHeaders, requestJson } from '../../api/client'
import { MetricIcon, getMetricThemeClass } from '../../components/Icons'
import { StateBanner } from '../../components/StateBanner'
import { useAuth } from '../auth/AuthProvider'
import { createPreset, normalMetrics } from './presets'
import type { DraftMetrics, MetricDraft } from './presets'
import type { MeasurementRecord, MetricCode, MetricStatus, QueueEntry, WorkspaceDetail } from './types'

const metricFields: { code: MetricCode; label: string; unit: string }[] = [
  { code: 'temperature', label: 'Nhiệt độ', unit: '°C' },
  { code: 'airHumidity', label: 'Độ ẩm không khí', unit: '%' },
  { code: 'pressure', label: 'Áp suất', unit: 'hPa' },
  { code: 'light', label: 'Ánh sáng', unit: 'lx' },
  { code: 'soilMoisture', label: 'Độ ẩm đất', unit: '%' },
]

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
  workspace, nodes, onChanged, presetRequest,
}: {
  workspace: WorkspaceDetail
  nodes: { id: string; device_id: string; name: string }[]
  onChanged: () => Promise<void>
  presetRequest: { id: number; name: string; workspaceId: string } | null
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
  const [flashed, setFlashed] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    controller.current?.abort()
    if (flashTimer.current) clearTimeout(flashTimer.current)
  }, [])

  useEffect(() => {
    if (presetRequest?.workspaceId === workspace.id) {
      choosePreset(presetRequest.name)
      setFlashed(true)
      if (flashTimer.current) clearTimeout(flashTimer.current)
      flashTimer.current = setTimeout(() => setFlashed(false), 1200)
    }
  }, [presetRequest?.id])

  function choosePreset(preset: string) {
    const now = Math.floor(Date.now() / 1000)
    let draft: ReturnType<typeof createPreset>
    try {
      draft = createPreset(preset, now, workspace.timeline.replay_anchor_epoch)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không điền được mẫu.')
      return
    }
    setRecvTime(draft.recvTime)
    setTNode(draft.tNode)
    setTimeStatus(draft.timeStatus)
    setMetrics(draft.metrics)
    setMessage('Mẫu đã điền vào bản nháp. Kiểm tra rồi bấm Thêm vào queue.')
  }

  function refreshTimestamps() {
    const now = Math.floor(Date.now() / 1000)
    setRecvTime(String(now))
    if (timeStatus === 'VALID') setTNode(String(now - 2))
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
        setMessage('Đã lưu bản đo vào queue. Số seq đã tăng sẵn cho lượt tiếp theo.')
      } catch {
        setMessage('Đã thêm bản đo, nhưng chưa tải lại được queue. Hãy tải lại trang để đối chiếu.')
      }
    } catch (error) {
      if (!active.signal.aborted) {
        setMessage(
          error instanceof ApiError
            ? error.message
            : 'Chưa xác nhận được kết quả thêm queue. Hãy tải lại workspace trước khi thử lại.',
        )
        try { await onChanged() } catch { /* Giữ thông báo chưa xác nhận; không thêm lại tự động. */ }
      }
    } finally {
      if (!active.signal.aborted) setBusy(false)
    }
  }

  return (
    <section
      className={`card stack sim-composer-card ${flashed ? 'sim-composer-flash' : ''}`}
      aria-label="Soạn bản đo"
    >
      <div className="row-between" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 style={{ marginBottom: 4 }}>Bản đo mới</h2>
          <p className="muted" style={{ margin: 0 }}>
            Năm đại lượng đúng thứ tự ingestion. Mẫu nhanh chỉ điền nháp; Backend quyết định ACK2 khi gửi.
          </p>
        </div>
        <button type="button" className="btn-secondary btn-sm" onClick={refreshTimestamps}>
          Lấy giờ hiện tại
        </button>
      </div>

      {message && <StateBanner tone="info" message={message} />}

      <div className="sim-preset-row">
        <button type="button" className="btn-secondary btn-sm" onClick={() => choosePreset('normal')}>
          Mẫu bình thường
        </button>
        <button type="button" className="btn-secondary btn-sm" onClick={() => choosePreset('zero-error')}>
          Mẫu 0 & lỗi cảm biến
        </button>
        <button type="button" className="btn-secondary btn-sm" onClick={() => choosePreset('unknown')}>
          Mẫu UNKNOWN
        </button>
      </div>

      <form className="stack" onSubmit={event => void enqueue(event)}>
        <div className="sim-composer-node-row">
          <label>
            Node
            {!advanced ? (
              <select name="device_id" value={deviceId} onChange={event => setDeviceId(event.target.value)}>
                <option value="">Chọn Node đã ghép</option>
                {nodes.map(node => (
                  <option key={node.id} value={node.device_id}>
                    {node.device_id} · {node.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                name="device_id"
                className="mono"
                spellCheck={false}
                autoComplete="off"
                value={deviceId}
                maxLength={128}
                onChange={event => setDeviceId(event.target.value)}
                placeholder="Mã Node chưa ghép…"
              />
            )}
          </label>

          <label className="sim-check-inline">
            <input
              name="advanced_node_mode"
              type="checkbox"
              checked={advanced}
              onChange={event => setAdvanced(event.target.checked)}
            />
            <span>Chế độ nâng cao</span>
          </label>

          <label>
            Ưu tiên
            <select
              name="priority"
              value={priority}
              onChange={event => setPriority(event.target.value as 'online' | 'backlog')}
            >
              <option value="online">Online</option>
              <option value="backlog">Backlog</option>
            </select>
          </label>
        </div>

        <div className="sim-metrics-grid">
          <div className="sim-metric-head">
            <span>Đại lượng</span>
            <span>Trạng thái cảm biến</span>
            <span>Giá trị</span>
          </div>
          {metricFields.map(({ code, label, unit }) => (
            <div className="sim-metric-row" key={code}>
              <div className="sim-metric-name">
                <span className="sim-metric-label-group">
                  <span className={`metric-icon-box-sm ${getMetricThemeClass(code)}`} aria-hidden="true">
                    <MetricIcon code={code} size={15} />
                  </span>
                  <span>{label}</span>
                </span>
                <span className="sim-unit-tag" translate="no">{unit}</span>
              </div>
              <select
                name={`${code}_status`}
                aria-label={`${label} trạng thái`}
                value={metrics[code].status}
                onChange={event => setMetric(code, { status: event.target.value as MetricStatus })}
              >
                <option value="OK">OK</option>
                <option value="READ_ERROR">READ_ERROR</option>
                <option value="INVALID_VALUE">INVALID_VALUE</option>
              </select>
              <input
                name={`${code}_value`}
                className="mono tabular"
                aria-label={`${label} giá trị`}
                type="number"
                step="any"
                value={metrics[code].value}
                disabled={metrics[code].status !== 'OK'}
                onChange={event => setMetric(code, { value: event.target.value })}
              />
            </div>
          ))}
        </div>

        <div className="sim-composer-meta">
          <label>
            boot_id
            <input
              name="boot_id"
              className="mono tabular"
              type="number"
              min="0"
              value={bootId}
              onChange={event => setBootId(event.target.value)}
            />
          </label>
          <label>
            seq
            <input
              name="seq"
              className="mono tabular"
              type="number"
              min="1"
              value={seq}
              onChange={event => setSeq(event.target.value)}
            />
          </label>
          <label>
            Trạng thái giờ đo
            <select
              name="time_status"
              value={timeStatus}
              onChange={event => setTimeStatus(event.target.value as 'VALID' | 'UNKNOWN')}
            >
              <option value="VALID">VALID</option>
              <option value="UNKNOWN">UNKNOWN</option>
            </select>
          </label>
          <label>
            Giờ Node đo (Unix s)
            <input
              name="t_node"
              className="mono tabular"
              type="number"
              min="0"
              value={tNode}
              disabled={timeStatus === 'UNKNOWN'}
              onChange={event => setTNode(event.target.value)}
            />
          </label>
          <label>
            Giờ Gateway nhận (s)
            <input
              name="recv_time"
              className="mono tabular"
              type="number"
              min="0"
              value={recvTime}
              onChange={event => setRecvTime(event.target.value)}
            />
          </label>
          <label>
            RSSI (tùy chọn)
            <input
              name="rssi"
              className="mono tabular"
              type="number"
              step="any"
              value={rssi}
              onChange={event => setRssi(event.target.value)}
            />
          </label>
        </div>

        <div className="row-between">
          <span className="muted">Identity: <span className="mono">{deviceId || '—'} · {bootId} / {seq}</span></span>
          <button
            type="submit"
            className="btn-primary"
            disabled={busy || workspace.stale || !auth.canWrite() || !deviceId.trim()}
          >
            {busy ? 'Đang lưu…' : 'Thêm vào queue'}
          </button>
        </div>
      </form>
    </section>
  )
}
