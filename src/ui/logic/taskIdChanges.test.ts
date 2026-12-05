import { describe, expect, test } from 'vitest'
import { emitTaskIdChange, onTaskIdChange } from './taskIdChanges'

describe('task id changes', () => {
  test('reach each listener until it stops listening', () => {
    const changes: string[] = []
    const stop = onTaskIdChange((previousId, id) => changes.push(`${previousId}>${id}`))
    emitTaskIdChange('a', 'b')
    stop()
    emitTaskIdChange('b', 'c')
    expect(changes).toEqual(['a>b'])
  })
})
