import { useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, mutationHeaders, requestJson } from '../../api/client'
import { StateBanner } from '../../components/StateBanner'
import { useAuth } from '../auth/AuthProvider'
import type { MetricCode, MetricStatus, QueueEntry, WorkspaceDetail } from './types'

function RecordRow({ entry, onSelect }: { entry: QueueEntry; onSelect: (entry: QueueEntry) => void }) {
  return (
    <li className="simulator-queue-item">
      <details>
        <summary>
          <strong>{entry.record.device_id}</strong> · boot {entry.record.boot_id} / seq {entry.record.seq}
          {' · '}{entry.priority} · {entry.state}
          {entry.reason ? ` · ${entry.reason}` : ''}
        </summary>
        <pre className="simulator-record-json">{JSON.stringify(entry.record, null, 2)}</pre>
      </details>
      <button type="button" className="btn-secondary btn-sm" onClick={() => onSelect(entry)}>
        Chuẩn bị bản sao
      </button>
    </li>
  )
}

export function QueueView({ workspace, onChanged }: {
  workspace: WorkspaceDetail
  onChanged: () => Promise<void>
}) {
  const auth = useAuth()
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
      setMessage('Đã thêm bản sao vào pending. Identity và giờ gốc được giữ nguyên.')
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message
        : 'Chưa xác nhận được bản sao. Hãy tải lại queue trước khi thử lại.')
      try { await onChanged() } catch { /* Không tự thêm lại khi response chưa rõ. */ }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card stack" aria-label="Hàng đợi bản đo">
      <h2>Hàng đợi</h2>
      <p className="muted">Bản đã lưu giữ nguyên identity và nội dung qua tải lại hoặc khởi động lại Backend.</p>
      {message && <StateBanner tone="info" message={message} />}
      <div className="simulator-queue-columns">
        <div>
          <h3>Pending ({workspace.pending.length})</h3>
          {workspace.pending.length === 0 ? <p className="muted">Chưa có bản chờ gửi.</p>
            : <ul>{workspace.pending.map(entry => <RecordRow key={entry.entry_id} entry={entry} onSelect={selectSource} />)}</ul>}
        </div>
        <div>
          <h3>Cách ly ({workspace.quarantine.length})</h3>
          {workspace.quarantine.length === 0 ? <p className="muted">Chưa có bản bị cách ly.</p>
            : <ul>{workspace.quarantine.map(entry => <RecordRow key={entry.entry_id} entry={entry} onSelect={selectSource} />)}</ul>}
        </div>
        <div>
          <h3>Đã release ({workspace.released.length})</h3>
          {workspace.released.length === 0 ? <p className="muted">Chưa có bản đã release.</p>
            : <ul>{workspace.released.map(entry => <RecordRow key={entry.entry_id} entry={entry} onSelect={selectSource} />)}</ul>}
        </div>
      </div>
      {source && (
        <form className="stack-sm" onSubmit={event => void copy(event)}>
          <h3>Tạo từ {source.record.device_id} · boot {source.record.boot_id} / seq {source.record.seq}</h3>
          <p className="muted">Kiểm nội dung gốc ở trên. Chỉ bấm xác nhận khi muốn thêm một entry mới vào pending.</p>
          <div className="row">
            <label>Kiểu bản sao
              <select value={mode} onChange={event => setMode(event.target.value as 'identical' | 'conflict')}>
                <option value="identical">Giữ nguyên bản gốc</option>
                <option value="conflict">Xung đột cùng identity</option>
              </select>
            </label>
            {mode === 'conflict' && <>
              <label>Đại lượng đổi
                <select value={metric} onChange={event => setMetric(event.target.value as MetricCode)}>
                  <option value="temperature">Nhiệt độ</option><option value="airHumidity">Độ ẩm không khí</option>
                  <option value="pressure">Áp suất</option><option value="light">Ánh sáng</option>
                  <option value="soilMoisture">Độ ẩm đất</option>
                </select>
              </label>
              <label>Trạng thái
                <select value={status} onChange={event => setStatus(event.target.value as MetricStatus)}>
                  <option value="OK">OK</option><option value="READ_ERROR">READ_ERROR</option>
                  <option value="INVALID_VALUE">INVALID_VALUE</option>
                </select>
              </label>
              {status === 'OK' && <label>Giá trị mới
                <input type="number" step="any" value={value} onChange={event => setValue(event.target.value)} />
              </label>}
            </>}
          </div>
          <div className="row">
            <button type="submit" className="btn-primary" disabled={busy || workspace.stale || !auth.canWrite()}>
              {busy ? 'Đang thêm…' : 'Xác nhận thêm bản sao'}
            </button>
            <button type="button" className="btn-secondary" onClick={() => setSource(null)}>Hủy</button>
          </div>
        </form>
      )}
    </section>
  )
}
