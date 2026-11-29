import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, getJson, mutationHeaders, requestJson } from '../../api/client'
import { StateBanner } from '../../components/StateBanner'
import { StatusBadge } from '../../components/StatusBadge'
import type { BadgeTone } from '../../components/StatusBadge'
import { useAuth } from '../auth/AuthProvider'
import type { Scenario, ScenarioCheck, ScenarioStep, WorkspaceDetail } from './types'

function Destination({ href, label }: { href: string; label: string }) {
  return href.startsWith('/') ? (
    <Link to={href} target="_blank" rel="noopener noreferrer" className="sim-link-pill">
      {label}
    </Link>
  ) : (
    <a href={href} target="_blank" rel="noopener noreferrer" className="sim-link-pill">
      {label}
    </a>
  )
}

function checkTone(status: ScenarioCheck['status'] | undefined): BadgeTone {
  if (status === 'PASS') return 'ok'
  if (status === 'FAIL') return 'err'
  return 'neutral'
}

function checkLabel(status: ScenarioCheck['status'] | undefined): string {
  if (status === 'PASS') return 'Đạt'
  if (status === 'FAIL') return 'Lỗi'
  return 'Chưa chạy'
}

function CheckStepCard({
  scenarioId,
  step,
  stepIndex,
  totalSteps,
  check,
  workspace,
  onChanged,
  onPreset,
  onPrev,
  onNext,
}: {
  scenarioId: string
  step: ScenarioStep
  stepIndex: number
  totalSteps: number
  check: ScenarioCheck | undefined
  workspace: WorkspaceDetail
  onChanged: () => Promise<void>
  onPreset: (preset: string) => void
  onPrev: () => void
  onNext: () => void
}) {
  const auth = useAuth()
  const [status, setStatus] = useState<ScenarioCheck['status']>(check?.status ?? 'NOT_RUN')
  const [note, setNote] = useState(check?.note ?? '')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    setStatus(check?.status ?? 'NOT_RUN')
    setNote(check?.note ?? '')
    setMessage('')
  }, [scenarioId, step.id, check?.status, check?.note])

  const replayLocked = Boolean(
    step.preset?.startsWith('replay:') && workspace.timeline.replay_anchor_epoch === null,
  )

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
      setMessage(
        error instanceof ApiError
          ? error.message
          : 'Chưa xác nhận được kết quả lưu. Tải lại workspace để đối chiếu trước khi lưu tiếp.',
      )
      try { await onChanged() } catch { /* Không tự gửi lại PATCH khi response chưa rõ. */ }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="sim-active-step">
      <div className="row-between">
        <h3>
          Bước {stepIndex + 1}/{totalSteps} · {step.title}
        </h3>
        <StatusBadge tone={checkTone(check?.status)} label={`Đã lưu: ${checkLabel(check?.status)}`} />
      </div>

      <div className="sim-step-section">
        <span className="sim-step-label">Thao tác thực hiện</span>
        <p style={{ margin: 0 }}>{step.action}</p>
        {step.preset && (
          <div className="row" style={{ marginTop: 4 }}>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={replayLocked}
              onClick={() => onPreset(step.preset!)}
            >
              Điền mẫu vào bản nháp
            </button>
            {replayLocked && (
              <span className="muted">Cần bấm Lưu mốc replay mới trước khi điền mẫu replay.</span>
            )}
          </div>
        )}
      </div>

      <div className="sim-step-section">
        <span className="sim-step-label">Kỳ vọng đối chiếu</span>
        <p style={{ margin: 0 }}>{step.expected}</p>
        {step.links.length > 0 && (
          <div className="sim-quick-links" style={{ marginTop: 4 }}>
            {step.links.map(link => (
              <Destination key={link.href} href={link.href} label={link.label} />
            ))}
          </div>
        )}
      </div>

      <form className="stack-sm" onSubmit={event => void save(event)}>
        <span className="sim-step-label">Đánh giá sau đối chiếu</span>
        <div className="sim-eval-group" role="group" aria-label="Trạng thái đánh giá bước">
          {(['NOT_RUN', 'PASS', 'FAIL'] as const).map(option => (
            <button
              key={option}
              type="button"
              className={`sim-eval-btn ${status === option ? `selected-${option}` : ''}`}
              aria-pressed={status === option}
              onClick={() => setStatus(option)}
            >
              {checkLabel(option)}
            </button>
          ))}
        </div>

        <label>
          Ghi chú đối chiếu
          <textarea
            name="step_note"
            className="sim-note-input"
            value={note}
            maxLength={500}
            onChange={event => setNote(event.target.value)}
            placeholder="Ghi điều đã thấy ở Dashboard, lịch sử hoặc cảnh báo…"
          />
        </label>

        <div className="row-between">
          <button
            type="submit"
            className="btn-primary btn-sm"
            disabled={busy || workspace.stale || !auth.canWrite()}
          >
            {busy ? 'Đang lưu…' : 'Lưu kết quả bước'}
          </button>
          <div className="row">
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={stepIndex === 0}
              onClick={onPrev}
            >
              Bước trước
            </button>
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={stepIndex >= totalSteps - 1}
              onClick={onNext}
            >
              Bước tiếp
            </button>
          </div>
        </div>
      </form>

      {message && <StateBanner tone="info" message={message} />}
    </div>
  )
}

export function ScenarioGuide({ workspace, onChanged, onPreset }: {
  workspace: WorkspaceDetail
  onChanged: () => Promise<void>
  onPreset: (preset: string) => void
}) {
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [scenarioId, setScenarioId] = useState('')
  const [stepIndex, setStepIndex] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void getJson<{ items: Scenario[] }>('/api/v1/simulator/scenarios', controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        setScenarios(result.items)
        setScenarioId(result.items[0]?.id ?? '')
        setStepIndex(0)
      })
      .catch(reason => {
        if (!controller.signal.aborted) {
          setError(reason instanceof ApiError ? reason.message : 'Không tải được các bước hướng dẫn.')
        }
      })
    return () => controller.abort()
  }, [])

  const selected = scenarios.find(item => item.id === scenarioId)
  const safeIndex = selected ? Math.min(stepIndex, Math.max(0, selected.steps.length - 1)) : 0
  const activeStep = selected?.steps[safeIndex]

  function countPass(scenario: Scenario): number {
    return scenario.steps.filter(
      step => workspace.checks.find(
        item => item.scenario_id === scenario.id && item.step_id === step.id,
      )?.status === 'PASS',
    ).length
  }

  return (
    <section className="card stack" aria-label="Kịch bản kiểm thử">
      <div className="row-between">
        <h2 style={{ margin: 0 }}>Kịch bản từng bước</h2>
        {selected && (
          <StatusBadge
            tone={countPass(selected) === selected.steps.length ? 'ok' : 'neutral'}
            label={`${countPass(selected)}/${selected.steps.length} đạt`}
          />
        )}
      </div>

      <p className="muted" style={{ margin: 0 }}>
        Bấm Điền mẫu để đẩy dữ liệu nháp sang cột phải; bạn tự đánh dấu Đạt/Lỗi sau khi đối chiếu thực tế.
      </p>

      {error && <StateBanner tone="err" message={error} />}

      <label>
        Chọn kịch bản
        <select
          name="scenario_selector"
          value={scenarioId}
          onChange={event => {
            setScenarioId(event.target.value)
            setStepIndex(0)
          }}
        >
          {scenarios.map(item => (
            <option key={item.id} value={item.id}>
              {item.title} ({countPass(item)}/{item.steps.length} đạt)
            </option>
          ))}
        </select>
      </label>

      {selected && (
        <>
          <div className="sim-prep-box">
            <strong>Chuẩn bị:</strong> {selected.preparation}
          </div>

          <div className="sim-step-pills" role="tablist" aria-label="Danh sách bước trong kịch bản">
            {selected.steps.map((step, index) => {
              const saved = workspace.checks.find(
                item => item.scenario_id === selected.id && item.step_id === step.id,
              )
              const status = saved?.status ?? 'NOT_RUN'
              return (
                <button
                  key={step.id}
                  type="button"
                  role="tab"
                  aria-selected={index === safeIndex}
                  className={`sim-step-pill ${index === safeIndex ? 'active' : ''}`}
                  onClick={() => setStepIndex(index)}
                >
                  <span className={`sim-step-dot sim-step-dot-${status}`} aria-hidden="true" />
                  <span>{index + 1}. {step.title}</span>
                </button>
              )
            })}
          </div>

          {activeStep && (
            <CheckStepCard
              key={`${selected.id}.${activeStep.id}`}
              scenarioId={selected.id}
              step={activeStep}
              stepIndex={safeIndex}
              totalSteps={selected.steps.length}
              workspace={workspace}
              onChanged={onChanged}
              onPreset={onPreset}
              onPrev={() => setStepIndex(index => Math.max(0, index - 1))}
              onNext={() => setStepIndex(index => Math.min(selected.steps.length - 1, index + 1))}
              check={workspace.checks.find(
                item => item.scenario_id === selected.id && item.step_id === activeStep.id,
              )}
            />
          )}
        </>
      )}
    </section>
  )
}
