import { useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, mutationHeaders, requestJson } from '../../api/client'
import { StateBanner } from '../../components/StateBanner'
import { StatusBadge } from '../../components/StatusBadge'
import type { BadgeTone } from '../../components/StatusBadge'
import { useAuth } from '../auth/AuthProvider'
import type { MetricCode, MetricStatus, QueueEntry, WorkspaceDetail } from './types'

type QueueTab = 'pending' | 'quarantine' | 'released'

function reasonTone(entry: QueueEntry): BadgeTone {
  if (entry.state === 'released') return 'ok'
  if (entry.state === 'quarantine') return 'err'
  if (entry.reason === 'RETRY_LATER' || entry.reason === 'RECEIVING_DISABLED') return 'warn'
  return 'neutral'
}

function RecordRow({ entry, onSelect }: { entry: QueueEntry; onSelect: (entry: QueueEntry) => void }) {
  return (
    <li className="sim-queue-row">
      <div className="sim-queue-row-top">
        <div className="row">
          <strong className="mono" translate="no">{entry.record.device_id}</strong>
          <span className="mono tabular muted">
            boot {entry.record.boot_id} / seq {entry.record.seq}
          </span>
          <StatusBadge tone="neutral" dot={false} label={entry.priority} />
          {entry.reason && (
            <StatusBadge tone={reasonTone(entry)} dot={false} label={entry.reason} />
          )}
        </div>
        <button type="button" className="btn-secondary btn-sm" onClick={() => onSelect(entry)}>
          Chuẩn bị bản sao
        </button>
      </div>
      <details>
        <summary style={{ cursor: 'pointer', fontSize: '0.8125rem' }}>
          Xem JSON ({entry.record.measurements.temperature.value ?? entry.record.measurements.temperature.status} °C · {entry.record.time_status})
        </summary>
        <pre className="sim-record-json">{JSON.stringify(entry.record, null, 2)}</pre>
      </details>
    </li>
  )
}

export function QueueView({ workspace, onChanged }: {
  workspace: WorkspaceDetail
  onChanged: () => Promise<void>
}) {
  const auth = useAuth()
  const [tab, setTab] = useState<QueueTab>('pending')
  const [source, setSource] = useState<QueueEntry | null>(null)
  const [mode, setMode] = useState<'identical' | 'conflict'>('identical')
  const [metric, setMetric] = useState<MetricCode>('temperature')
  const [value, setValue] = useState('35')
  const [status, setStatus] = useState<MetricStatus>('OK')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  function selectSource(entry: QueueEntry) {
    setSource(entry)
    setMode('identical')
    setMetric('temperature')
    setValue(entry.record.measurements.temperature.value === 35 ? '36' : '35')
    setStatus('OK')
    setMessage('')
  }

  async function copy(event: FormEvent) {
    event.preventDefault()
    if (!source || !auth.session || !auth.canWrite() || workspace.stale || busy) return
    const number = Number(value)
    if (mode === 'conflict' && status === 'OK' && (!value.trim() || !Number.isFinite(number))) {
      setMessage('Giá trị xung đột phải là số hữu hạn.')
      return
    }
    const patch = mode === 'conflict' ? {
      measurements: { [metric]: { status, value: status === 'OK' ? number : null } },
    } : undefined
    setBusy(true)
    setMessage('')
    try {
      await requestJson<QueueEntry>(
        `/api/v1/simulator/workspaces/${workspace.id}/records/${source.entry_id}/copies`,
        {
          method: 'POST', headers: mutationHeaders(auth.session.csrf_token),
          body: JSON.stringify({ mode, patch }),
        },
      )
      await onChanged()
      setSource(null)
      setTab('pending')
      setMessage('Đã thêm bản sao vào Pending. Identity và giờ gốc được giữ nguyên.')
    } catch (error) {
      setMessage(
        error instanceof ApiError
          ? error.message
          : 'Chưa xác nhận được bản sao. Hãy tải lại queue trước khi thử lại.',
      )
      try { await onChanged() } catch { /* Không tự thêm lại khi response chưa rõ. */ }
    } finally {
      setBusy(false)
    }
  }

  const activeEntries = tab === 'pending'
    ? workspace.pending
    : tab === 'quarantine'
      ? workspace.quarantine
      : workspace.released

  const emptyText = tab === 'pending'
    ? 'Chưa có bản chờ gửi.'
    : tab === 'quarantine'
      ? 'Chưa có bản bị cách ly.'
      : 'Chưa có bản đã release.'

  return (
    <section className="card stack" aria-label="Hàng đợi bản đo">
      <div className="row-between">
        <div>
          <h2 style={{ marginBottom: 4 }}>Hàng đợi bản đo</h2>
          <p className="muted" style={{ margin: 0 }}>
            Chọn bản đã lưu để tạo lại nguyên bản (duplicate) hoặc tạo bản xung đột cùng identity.
          </p>
        </div>
      </div>

      {message && <StateBanner tone="info" message={message} />}

      {source && (
        <form className="sim-copy-drawer" onSubmit={event => void copy(event)}>
          <div className="row-between">
            <h3 style={{ margin: 0 }}>
              Tạo bản sao từ <span className="mono">{source.record.device_id}</span> · boot{' '}
              <span className="mono tabular">{source.record.boot_id}</span> / seq{' '}
              <span className="mono tabular">{source.record.seq}</span>
            </h3>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setSource(null)}>
              Đóng
            </button>
          </div>
          <p className="muted" style={{ margin: 0 }}>
            Chỉ bấm xác nhận khi muốn thêm một entry mới vào Pending.
          </p>
          <div className="sim-composer-meta">
            <label>
              Kiểu bản sao
              <select
                name="copy_mode"
                value={mode}
                onChange={event => setMode(event.target.value as 'identical' | 'conflict')}
              >
                <option value="identical">Giữ nguyên bản gốc</option>
                <option value="conflict">Xung đột cùng identity</option>
              </select>
            </label>
            {mode === 'conflict' && (
              <>
                <label>
                  Đại lượng đổi
                  <select
                    name="conflict_metric"
                    value={metric}
                    onChange={event => setMetric(event.target.value as MetricCode)}
                  >
                    <option value="temperature">Nhiệt độ</option>
                    <option value="airHumidity">Độ ẩm không khí</option>
                    <option value="pressure">Áp suất</option>
                    <option value="light">Ánh sáng</option>
                    <option value="soilMoisture">Độ ẩm đất</option>
                  </select>
                </label>
                <label>
                  Trạng thái
                  <select
                    name="conflict_status"
                    value={status}
                    onChange={event => setStatus(event.target.value as MetricStatus)}
                  >
                    <option value="OK">OK</option>
                    <option value="READ_ERROR">READ_ERROR</option>
                    <option value="INVALID_VALUE">INVALID_VALUE</option>
                  </select>
                </label>
                {status === 'OK' && (
                  <label>
                    Giá trị mới
                    <input
                      name="conflict_value"
                      className="mono tabular"
                      type="number"
                      step="any"
                      value={value}
                      onChange={event => setValue(event.target.value)}
                    />
                  </label>
                )}
              </>
            )}
          </div>
          <div className="row">
            <button type="submit" className="btn-primary btn-sm" disabled={busy || workspace.stale || !auth.canWrite()}>
              {busy ? 'Đang thêm…' : 'Xác nhận thêm bản sao'}
            </button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => setSource(null)}>
              Hủy
            </button>
          </div>
        </form>
      )}

      <div className="tabs" role="tablist" aria-label="Nhóm trạng thái hàng đợi">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'pending'}
          className={`tab-btn ${tab === 'pending' ? 'active' : ''}`}
          onClick={() => setTab('pending')}
        >
          Pending ({workspace.pending.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'quarantine'}
          className={`tab-btn ${tab === 'quarantine' ? 'active' : ''}`}
          onClick={() => setTab('quarantine')}
        >
          Cách ly ({workspace.quarantine.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'released'}
          className={`tab-btn ${tab === 'released' ? 'active' : ''}`}
          onClick={() => setTab('released')}
        >
          Đã release ({workspace.released.length})
        </button>
      </div>

      {activeEntries.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>{emptyText}</p>
      ) : (
        <ul className="sim-queue-list">
          {activeEntries.map(entry => (
            <RecordRow key={entry.entry_id} entry={entry} onSelect={selectSource} />
          ))}
        </ul>
      )}
    </section>
  )
}
