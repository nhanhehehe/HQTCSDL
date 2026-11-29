import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, mutationHeaders, requestJson } from '../../api/client'
import { StateBanner } from '../../components/StateBanner'
import { useAuth } from '../auth/AuthProvider'
import type { SimulatorCapabilities, WorkspaceDetail } from './types'

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${minutes} phút ${seconds % 60} giây`
}

export function TimingPanel({ workspace, monitoring, onChanged }: {
  workspace: WorkspaceDetail
  monitoring: SimulatorCapabilities['monitoring']
  onChanged: () => Promise<void>
}) {
  const auth = useAuth()
  const [minutes, setMinutes] = useState('1')
  const [clockNow, setClockNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    const interval = setInterval(() => setClockNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [])

  async function startReplay() {
    if (!auth.session || !auth.canWrite() || workspace.stale || busy) return
    setBusy(true)
    setMessage('')
    try {
      await requestJson(`/api/v1/simulator/workspaces/${workspace.id}/timeline/replay`, {
        method: 'POST', headers: mutationHeaders(auth.session.csrf_token), body: '{}',
      })
      await onChanged()
      setMessage('Đã lưu mốc replay trong workspace. Mẫu đầu/sau/bản muộn sẽ dùng lại mốc này.')
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Chưa xác nhận được mốc replay; tải lại workspace để kiểm tra.')
      try { await onChanged() } catch { /* Không tạo lại mốc tự động. */ }
    } finally { setBusy(false) }
  }

  async function startTimeout(event: FormEvent) {
    event.preventDefault()
    if (!auth.session || !auth.canWrite() || workspace.stale || busy) return
    const value = Number(minutes)
    if (!Number.isInteger(value) || value < 1 || value > 1440) {
      setMessage('T phải từ 1 đến 1440 phút.')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      await requestJson(`/api/v1/simulator/workspaces/${workspace.id}/timeline/timeout`, {
        method: 'POST', headers: mutationHeaders(auth.session.csrf_token),
        body: JSON.stringify({ wait_seconds: value * 60 }),
      })
      await onChanged()
      setMessage('Đồng hồ đã bắt đầu. Trạng thái TIMEOUT cần đối chiếu với worker thật.')
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Chưa xác nhận được đồng hồ; tải lại workspace để kiểm tra.')
      try { await onChanged() } catch { /* Không tự bắt đầu lại đồng hồ. */ }
    } finally { setBusy(false) }
  }

  const { replay_anchor_epoch: anchor, timeout_started_at: started, timeout_wait_seconds: wait } = workspace.timeline
  const elapsed = started ? Math.max(0, Math.floor((clockNow - Date.parse(started)) / 1000)) : 0
  const remaining = wait === null ? null : Math.max(0, wait - elapsed)
  return (
    <section className="card stack" aria-label="Mốc thời gian kiểm thử">
      <h2>Mốc replay và đồng hồ TIMEOUT</h2>
      {message && <StateBanner tone="info" message={message} />}
      {monitoring !== 'running' && <StateBanner tone="warn"
        message={`Worker đang ${monitoring}. Chưa thể kết luận cảnh báo cho replay/TIMEOUT.`} />}
      <div className="simulator-queue-columns">
        <div className="stack-sm">
          <h3>Replay</h3>
          <p>Mốc đã lưu: <strong>{anchor === null ? 'Chưa có'
            : new Date(anchor * 1000).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</strong></p>
          <p className="muted">Lưu mốc sau khi cấu hình ngưỡng. Ba mẫu replay dùng mốc, mốc +2 giây và bản muộn mốc +1 giây.</p>
          <button type="button" className="btn-secondary" onClick={() => void startReplay()}
            disabled={busy || workspace.stale || !auth.canWrite()}>Lưu mốc replay mới</button>
        </div>
        <div className="stack-sm">
          <h3>TIMEOUT</h3>
          <form className="row" onSubmit={event => void startTimeout(event)}>
            <label>T theo cấu hình (phút)
              <input type="number" min="1" max="1440" value={minutes}
                onChange={event => setMinutes(event.target.value)} />
            </label>
            <button type="submit" className="btn-secondary" disabled={busy || workspace.stale || !auth.canWrite()}>
              Bắt đầu đồng hồ
            </button>
          </form>
          {started && wait !== null && <p>
            Đã chờ <strong>{formatDuration(elapsed)}</strong> · Còn {formatDuration(remaining ?? 0)}.
            {remaining === 0 && ' Đã đủ thời gian trên đồng hồ; chờ worker và kiểm trang Cảnh báo.'}
          </p>}
          <p className="muted">Đồng hồ trình duyệt chỉ hỗ trợ quan sát; worker Backend mới quyết định mở hoặc đóng TIMEOUT.</p>
        </div>
      </div>
    </section>
  )
}
