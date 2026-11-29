import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, getJson, mutationHeaders, requestJson } from '../../api/client'
import { StateBanner } from '../../components/StateBanner'
import { useAuth } from '../auth/AuthProvider'
import type { Scenario, ScenarioCheck, ScenarioStep, WorkspaceDetail } from './types'

function Destination({ href, label }: { href: string; label: string }) {
  return href.startsWith('/') ? <Link to={href} target="_blank" rel="noopener noreferrer">{label}</Link>
    : <a href={href} target="_blank" rel="noopener noreferrer">{label}</a>
}

function CheckStep({ scenarioId, step, check, workspace, onChanged, onPreset }: {
  scenarioId: string
  step: ScenarioStep
  check: ScenarioCheck | undefined
  workspace: WorkspaceDetail
  onChanged: () => Promise<void>
  onPreset: (preset: string) => void
}) {
  const auth = useAuth()
  const [status, setStatus] = useState<ScenarioCheck['status']>(check?.status ?? 'NOT_RUN')
  const [note, setNote] = useState(check?.note ?? '')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    setStatus(check?.status ?? 'NOT_RUN')
    setNote(check?.note ?? '')
  }, [check?.status, check?.note])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!auth.session || !auth.canWrite() || workspace.stale || busy) return
    setBusy(true)
    setMessage('')
    try {
      await requestJson<ScenarioCheck>(
        `/api/v1/simulator/workspaces/${workspace.id}/checks/${scenarioId}/${step.id}`,
        {
          method: 'PATCH', headers: mutationHeaders(auth.session.csrf_token),
          body: JSON.stringify({ status, note }),
        },
      )
      await onChanged()
      setMessage('Đã lưu kết quả đối chiếu của bước này.')
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message
        : 'Chưa xác nhận được kết quả lưu. Tải lại workspace để đối chiếu trước khi lưu tiếp.')
      try { await onChanged() } catch { /* Không tự gửi lại PATCH khi response chưa rõ. */ }
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="simulator-step">
      <h3>{step.title}</h3>
      <p><strong>Thao tác:</strong> {step.action}</p>
      {step.preset && <button type="button" className="btn-secondary btn-sm"
        disabled={step.preset.startsWith('replay:') && workspace.timeline.replay_anchor_epoch === null}
        onClick={() => onPreset(step.preset!)}>Điền mẫu vào bản nháp</button>}
      <p><strong>Kỳ vọng:</strong> {step.expected}</p>
      <p className="row">Đối chiếu: {step.links.map(link => (
        <Destination key={link.href} href={link.href} label={link.label} />
      ))}</p>
      <form className="stack-sm" onSubmit={event => void save(event)}>
        <div className="row">
          <label>Đánh giá của bạn
            <select value={status} onChange={event => setStatus(event.target.value as ScenarioCheck['status'])}>
              <option value="NOT_RUN">Chưa chạy</option>
              <option value="PASS">Đạt</option>
              <option value="FAIL">Lỗi</option>
            </select>
          </label>
          <label className="simulator-note">Ghi chú đối chiếu
            <textarea value={note} maxLength={500} onChange={event => setNote(event.target.value)}
              placeholder="Ghi điều đã thấy ở Dashboard, lịch sử hoặc cảnh báo…" />
          </label>
        </div>
        <div className="row">
          <button type="submit" className="btn-secondary"
            disabled={busy || workspace.stale || !auth.canWrite()}>
            {busy ? 'Đang lưu…' : 'Lưu kết quả bước'}
          </button>
          {check && <span className="muted">Đã lưu: {check.status}</span>}
        </div>
      </form>
      {message && <StateBanner tone="info" message={message} />}
    </li>
  )
}

export function ScenarioGuide({ workspace, onChanged, onPreset }: {
  workspace: WorkspaceDetail
  onChanged: () => Promise<void>
  onPreset: (preset: string) => void
}) {
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [scenarioId, setScenarioId] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void getJson<{ items: Scenario[] }>('/api/v1/simulator/scenarios', controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        setScenarios(result.items)
        setScenarioId(result.items[0]?.id ?? '')
      })
      .catch(reason => {
        if (!controller.signal.aborted) setError(reason instanceof ApiError ? reason.message
          : 'Không tải được các bước hướng dẫn.')
      })
    return () => controller.abort()
  }, [])

  const selected = scenarios.find(item => item.id === scenarioId)
  return (
    <section className="card stack" aria-label="Kịch bản kiểm thử">
      <h2>Kịch bản từng bước</h2>
      <p className="muted">Chạy từng bước và kiểm kết quả ở màn hình liên quan. Liên kết đối chiếu mở tab mới để giữ queue ở tab Simulator và snapshot ở tab Báo cáo. Bạn tự đánh dấu Đạt/Lỗi sau khi đối chiếu; HTTP 200 không tự đánh dấu đạt.</p>
      {error && <StateBanner tone="err" message={error} />}
      <label>Chọn kịch bản
        <select value={scenarioId} onChange={event => setScenarioId(event.target.value)}>
          {scenarios.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>
      {selected && <>
        <p><strong>Chuẩn bị:</strong> {selected.preparation}</p>
        <ol className="simulator-steps">
          {selected.steps.map(step => <CheckStep key={`${selected.id}.${step.id}`}
            scenarioId={selected.id} step={step} workspace={workspace} onChanged={onChanged}
            onPreset={onPreset}
            check={workspace.checks.find(item => item.scenario_id === selected.id && item.step_id === step.id)} />)}
        </ol>
      </>}
    </section>
  )
}
