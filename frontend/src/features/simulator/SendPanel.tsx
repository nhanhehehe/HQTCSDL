import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, mutationHeaders, requestJson } from '../../api/client'
import { StateBanner } from '../../components/StateBanner'
import { useAuth } from '../auth/AuthProvider'
import type { SendOperation, WorkspaceDetail } from './types'

export function SendPanel({ workspace, onChanged }: {
  workspace: WorkspaceDetail
  onChanged: () => Promise<void>
}) {
  const auth = useAuth()
  const [apiKey, setApiKey] = useState('')
  const [batchSize, setBatchSize] = useState('50')
  const [simulateLost, setSimulateLost] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const controller = useRef<AbortController | null>(null)

  useEffect(() => () => controller.current?.abort(), [])

  async function send(event: FormEvent) {
    event.preventDefault()
    if (!auth.session || !auth.canWrite() || workspace.stale || busy) return
    const size = Number(batchSize)
    if (!Number.isInteger(size) || size < 1 || size > 50) {
      setMessage('Số bản gửi mỗi batch phải từ 1 đến 50.')
      return
    }
    const active = new AbortController()
    controller.current = active
    setBusy(true)
    setMessage('')
    try {
      await requestJson<SendOperation>(`/api/v1/simulator/workspaces/${workspace.id}/send`, {
        method: 'POST', headers: mutationHeaders(auth.session.csrf_token),
        body: JSON.stringify({
          api_key: apiKey, max_batch_size: size, simulate_lost_response: simulateLost,
        }),
        signal: active.signal,
        timeoutMs: 20000,
      })
      if (active.signal.aborted) return
      await onChanged()
      setMessage('Đã tải lại queue và operation. Xem ACK2 từng bản bên dưới.')
    } catch (error) {
      if (!active.signal.aborted) {
        setMessage(error instanceof ApiError ? error.message
          : 'Phản hồi web chưa rõ. Queue và operation cần được tải lại trước khi quyết định gửi tiếp.')
        try { await onChanged() } catch { /* Không tự retry POST send. */ }
      }
    } finally {
      if (!active.signal.aborted) setBusy(false)
    }
  }

  const operation = workspace.latest_operation
  return (
    <section className="card stack" aria-label="Gửi batch và ACK2">
      <h2>Gửi một batch</h2>
      <p className="muted">Key chỉ nằm trong bộ nhớ trang và request gửi. Khi rời Simulator hoặc đăng xuất, bạn cần nhập lại.</p>
      {message && <StateBanner tone="info" message={message} />}
      {operation?.state === 'UNCERTAIN' && <StateBanner tone="warn"
        message="Phản hồi chưa rõ. Kiểm lịch sử dữ liệu trước, rồi chủ động gửi lại đúng bản pending nếu cần." />}
      <form className="row" onSubmit={event => void send(event)}>
        <label>Gateway API key
          <input type="password" autoComplete="off" value={apiKey}
            onChange={event => setApiKey(event.target.value)} placeholder="Nhập key của Gateway đã chọn" />
        </label>
        <label>Số bản tối đa
          <input type="number" min="1" max="50" value={batchSize}
            onChange={event => setBatchSize(event.target.value)} />
        </label>
        <label className="row">Mô phỏng mất ACK2
          <input type="checkbox" checked={simulateLost} onChange={event => setSimulateLost(event.target.checked)} />
        </label>
        <button type="submit" className="btn-primary"
          disabled={busy || !auth.canWrite() || workspace.stale || workspace.pending.length === 0 || !apiKey}>
          {busy ? 'Đang gửi…' : 'Gửi một batch'}
        </button>
      </form>
      {operation && (
        <div className="stack-sm">
          <h3>Operation gần nhất · {operation.state}</h3>
          <p>HTTP: <strong>{operation.http_status ?? 'Chưa rõ'}</strong>
            {' · '}Đã gửi: {operation.sent_count}
            {' · '}Release: {operation.released}
            {' · '}Giữ pending: {operation.kept_pending}
            {' · '}Quarantine: {operation.quarantined}</p>
          {operation.error_code && <p>Mã lỗi: <strong>{operation.error_code}</strong></p>}
          {operation.retry_after_seconds !== null && <p>Chờ ít nhất {operation.retry_after_seconds} giây trước khi thử lại.</p>}
          {operation.records.length > 0 && (
            <div className="simulator-table-wrap">
              <table className="simulator-table">
                <thead><tr><th>Index</th><th>Entry</th><th>ACK2</th><th>Hành động</th><th>Lý do</th></tr></thead>
                <tbody>{operation.records.map(row => (
                  <tr key={`${operation.id}-${row.index}`}>
                    <td>{row.index}</td><td className="mono">{row.entry_id.slice(0, 8)}…</td>
                    <td>{row.status ?? 'Không xác minh'}</td><td>{row.action}</td><td>{row.reason ?? '—'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <p>Đối chiếu: <Link to="/dashboard">Dashboard</Link> · <Link to="/measurements">Dữ liệu đo</Link>.</p>
        </div>
      )}
    </section>
  )
}
