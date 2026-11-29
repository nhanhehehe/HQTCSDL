import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, mutationHeaders, requestJson } from '../../api/client'
import { EyeIcon, EyeOffIcon } from '../../components/Icons'
import { StateBanner } from '../../components/StateBanner'
import { StatusBadge } from '../../components/StatusBadge'
import type { BadgeTone } from '../../components/StatusBadge'
import { useAuth } from '../auth/AuthProvider'
import type { SendOperation, WorkspaceDetail } from './types'

function operationTone(operation: SendOperation): BadgeTone {
  if (operation.state === 'UNCERTAIN') return 'warn'
  if (operation.state === 'IN_FLIGHT') return 'neutral'
  if (operation.error_code || (operation.http_status !== null && operation.http_status >= 400)) return 'err'
  if (operation.quarantined > 0 || operation.kept_pending > 0) return 'warn'
  return 'ok'
}

function httpTone(status: number | null): BadgeTone {
  if (status === null) return 'warn'
  if (status >= 200 && status < 300) return 'ok'
  return 'err'
}

function ackTone(status: string | null): BadgeTone {
  if (status === 'STORED' || status === 'ALREADY_EXISTS') return 'ok'
  if (status === 'RETRY_LATER') return 'warn'
  if (status === 'REJECTED') return 'err'
  return 'neutral'
}

function actionTone(action: 'RELEASE' | 'RETRY' | 'QUARANTINE'): BadgeTone {
  if (action === 'RELEASE') return 'ok'
  if (action === 'RETRY') return 'warn'
  return 'err'
}

export function SendPanel({ workspace, onChanged }: {
  workspace: WorkspaceDetail
  onChanged: () => Promise<void>
}) {
  const auth = useAuth()
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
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
        setMessage(
          error instanceof ApiError
            ? error.message
            : 'Phản hồi web chưa rõ. Queue và operation cần được tải lại trước khi quyết định gửi tiếp.',
        )
        try { await onChanged() } catch { /* Không tự retry POST send. */ }
      }
    } finally {
      if (!active.signal.aborted) setBusy(false)
    }
  }

  const operation = workspace.latest_operation
  return (
    <section className="card stack" aria-label="Gửi batch và ACK2">
      <div className="row-between">
        <div>
          <h2 style={{ marginBottom: 4 }}>Gửi batch & Kết quả ACK2</h2>
          <p className="muted" style={{ margin: 0 }}>
            Key chỉ nằm trong bộ nhớ trang. Khi rời Simulator hoặc đăng xuất, bạn cần nhập lại.
          </p>
        </div>
        <StatusBadge
          tone={workspace.pending.length > 0 ? 'warn' : 'neutral'}
          label={workspace.pending.length > 0 ? `Chờ gửi: ${workspace.pending.length} bản` : 'Hàng đợi trống'}
        />
      </div>

      {message && <StateBanner tone="info" message={message} />}
      {operation?.state === 'UNCERTAIN' && (
        <StateBanner
          tone="warn"
          message="Phản hồi chưa rõ. Kiểm lịch sử dữ liệu trước, rồi chủ động gửi lại đúng bản pending nếu cần."
        />
      )}

      <form className="sim-send-form" onSubmit={event => void send(event)}>
        <label>
          Gateway API key
          <div className="sim-key-wrap">
            <input
              name="gateway_api_key"
              type={showKey ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              value={apiKey}
              onChange={event => setApiKey(event.target.value)}
              placeholder="Nhập API key…"
            />
            <button
              type="button"
              className="btn-secondary btn-sm"
              aria-label={showKey ? 'Ẩn API key' : 'Hiện API key'}
              aria-pressed={showKey}
              onClick={() => setShowKey(previous => !previous)}
            >
              {showKey ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
              <span>{showKey ? 'Ẩn' : 'Hiện'}</span>
            </button>
          </div>
        </label>

        <label>
          Số bản tối đa
          <input
            name="max_batch_size"
            className="mono tabular"
            type="number"
            min="1"
            max="50"
            value={batchSize}
            onChange={event => setBatchSize(event.target.value)}
          />
        </label>

        <label className="sim-check-inline">
          <input
            name="simulate_lost_response"
            type="checkbox"
            checked={simulateLost}
            onChange={event => setSimulateLost(event.target.checked)}
          />
          <span>Mất ACK2</span>
        </label>

        <button
          type="submit"
          className="btn-primary"
          disabled={busy || !auth.canWrite() || workspace.stale || workspace.pending.length === 0 || !apiKey}
        >
          {busy ? 'Đang gửi…' : `Gửi batch (${workspace.pending.length})`}
        </button>
      </form>

      {operation && (
        <div className="sim-op-box">
          <div className="sim-op-header">
            <div className="row">
              <strong style={{ fontSize: '0.875rem' }}>Operation gần nhất</strong>
              <StatusBadge tone={operationTone(operation)} label={operation.state} />
              <StatusBadge
                tone={httpTone(operation.http_status)}
                dot={false}
                label={`HTTP ${operation.http_status ?? 'Chưa rõ'}`}
              />
              {operation.error_code && (
                <StatusBadge tone="err" dot={false} label={operation.error_code} />
              )}
            </div>
            <div className="row" style={{ fontSize: '0.8125rem' }}>
              <Link to="/dashboard" target="_blank" rel="noopener noreferrer">Dashboard</Link>
              <span>·</span>
              <Link to="/measurements" target="_blank" rel="noopener noreferrer">Dữ liệu đo</Link>
            </div>
          </div>

          <div className="sim-op-counts">
            <div className="sim-op-stat">
              <span>Đã gửi</span>
              <strong>{operation.sent_count}</strong>
            </div>
            <div className="sim-op-stat sim-op-stat-release">
              <span>Release</span>
              <strong>{operation.released}</strong>
            </div>
            <div className="sim-op-stat sim-op-stat-pending">
              <span>Giữ pending</span>
              <strong>{operation.kept_pending}</strong>
            </div>
            <div className="sim-op-stat sim-op-stat-quarantine">
              <span>Quarantine</span>
              <strong>{operation.quarantined}</strong>
            </div>
          </div>

          {operation.retry_after_seconds !== null && (
            <StateBanner
              tone="warn"
              message={`Backend yêu cầu chờ ít nhất ${operation.retry_after_seconds} giây trước khi thử lại.`}
            />
          )}

          {operation.records.length > 0 && (
            <div className="sim-table-wrap">
              <table className="sim-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Entry</th>
                    <th>ACK2</th>
                    <th>Hành động</th>
                    <th>Lý do</th>
                  </tr>
                </thead>
                <tbody>
                  {operation.records.map(row => (
                    <tr key={`${operation.id}-${row.index}`}>
                      <td className="mono tabular">{row.index}</td>
                      <td className="mono">{row.entry_id.slice(0, 8)}…</td>
                      <td>
                        <StatusBadge
                          tone={ackTone(row.status)}
                          label={row.status ?? 'Không xác minh'}
                        />
                      </td>
                      <td>
                        <StatusBadge tone={actionTone(row.action)} dot={false} label={row.action} />
                      </td>
                      <td className="mono">{row.reason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
