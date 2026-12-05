import { useEffect, type RefObject } from 'react'
import type { Task } from '@shared/taskTypes'
import type { DataGridTableInstance } from '@/components/reui/data-grid/data-grid'
import type { DataGridCellSelectionApi } from '@/components/reui/data-grid/data-grid-cell-selection'
import { onTaskIdChange } from '@/logic/taskIdChanges'

// The grid keeps its focused cell by row id. When an edit gives the task a new
// id, the focused cell moves to the task's new row, or the arrow keys would
// start from a row that is gone. Focus elsewhere, such as in the search field,
// stays there.
export const useFocusFollowsTask = (
  table: DataGridTableInstance<Task>,
  cellSelection: RefObject<DataGridCellSelectionApi | null>,
): void => {
  useEffect(
    () =>
      onTaskIdChange((previousId, id) => {
        const focused = table.atoms.cellSelection?.get()?.at(-1)
        if (focused?.anchorRowId === previousId) {
          cellSelection.current?.focusCell(id, focused.anchorColumnId, { keepFocusElsewhere: true })
        }
      }),
    [table, cellSelection],
  )
}
