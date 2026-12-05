import { describe, expect, test } from 'vitest'
import { getDataGridColumnSizeVarName, getDataGridHeaderSizeVarName } from './data-grid-size-vars'

// Letters, digits, "-" and "_" only, so var() accepts the name without escapes.
const cssIdent = /^--[A-Za-z0-9_-]+$/u

describe('column size variable names', () => {
  test('keep a plain id as it is', () => {
    expect(getDataGridColumnSizeVarName('description')).toBe('--col-description-size')
    expect(getDataGridHeaderSizeVarName('dueDate')).toBe('--header-dueDate-size')
  })

  test('are CSS identifiers for field ids with colons, spaces and other letters', () => {
    for (const id of ['field:source', 'field:agent 2026-06-14', 'field:zażółć', 'field:a.b/c', 'field:😀']) {
      expect(getDataGridColumnSizeVarName(id)).toMatch(cssIdent)
      expect(getDataGridHeaderSizeVarName(id)).toMatch(cssIdent)
    }
    expect(getDataGridColumnSizeVarName('field:source')).toBe('--col-field_3a_source-size')
  })

  test('stay different for different ids', () => {
    const ids = ['field:a b', 'field:a_b', 'field:a_20_b', 'field_3a_a b', 'field-a b']
    expect(new Set(ids.map(getDataGridColumnSizeVarName)).size).toBe(ids.length)
  })
})
