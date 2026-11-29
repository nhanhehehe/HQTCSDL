import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(
  new URL('../src/features/simulator/presets.ts', import.meta.url), 'utf8',
)
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText
const moduleUrl = `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
const { createPreset } = await import(moduleUrl)

test('boundary templates keep five metrics in canonical order and preserve zero/null', () => {
  const result = createPreset('zero-error', 1_700_000_000)
  assert.deepEqual(Object.keys(result.metrics), [
    'temperature', 'airHumidity', 'pressure', 'light', 'soilMoisture',
  ])
  assert.equal(result.metrics.temperature.value, '0')
  assert.deepEqual(result.metrics.light, { value: '', status: 'READ_ERROR' })
  assert.deepEqual(result.metrics.soilMoisture, { value: '', status: 'INVALID_VALUE' })
  assert.equal(result.tNode, '1699999998')
})

test('UNKNOWN, late and threshold presets only produce draft data', () => {
  const unknown = createPreset('unknown', 1_700_000_000)
  assert.equal(unknown.timeStatus, 'UNKNOWN')
  const late = createPreset('late', 1_700_000_000)
  assert.equal(late.tNode, '1699999970')
  for (const value of ['18', '30', '17', '35', '25']) {
    const preset = createPreset(`temperature:${value}`, 1_700_000_000)
    assert.equal(preset.metrics.temperature.value, value)
    assert.equal(preset.metrics.airHumidity.value, '75.24')
  }
})

test('replay presets reuse a stored anchor with ordered event times', () => {
  assert.throws(() => createPreset('replay:first', 1_700_000_100), /Lưu mốc replay/)
  const first = createPreset('replay:first', 1_700_000_100, 1_700_000_000)
  const later = createPreset('replay:later', 1_700_000_100, 1_700_000_000)
  const late = createPreset('replay:late', 1_700_000_100, 1_700_000_000)
  assert.deepEqual([first.tNode, late.tNode, later.tNode], [
    '1700000000', '1700000001', '1700000002',
  ])
  assert.equal(first.recvTime, late.recvTime)
  assert.deepEqual([first, late, later].map(item => item.metrics.temperature.value), [
    '25', '17', '35',
  ])
})
