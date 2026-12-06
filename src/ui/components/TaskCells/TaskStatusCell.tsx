import { useRef } from 'react'
import { taskStatuses, type Task, type TaskStatus } from '@shared/taskTypes'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { findFocusableGrid } from '@/lib/focusableGrid'
import { updateTask } from '@/logic/taskActions'
import { statusLabels } from '@/logic/taskLabels'
import { cellTriggerClassName } from './cellTriggerClassName'
import { TaskStatusIcon } from './TaskStatusIcon'

export const TaskStatusCell = ({ task }: { task: Task }) => {
  const triggerRef = useRef<HTMLButtonElement>(null)
  // A new status can move the task to another row: a recurring task that is
  // done gives its row to its next occurrence, and a view can hide done
  // tasks. Focus goes to the grid instead of this trigger, and the grid's
  // focused cell follows the task.
  const gridToFocus = useRef<HTMLElement | null>(null)

  const changeStatus = (status: TaskStatus): void => {
    gridToFocus.current = findFocusableGrid(triggerRef.current)
    void updateTask(task, { status })
  }

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          gridToFocus.current = null
        }
      }}
    >
      <DropdownMenuTrigger
        ref={triggerRef}
        className={cellTriggerClassName}
        aria-label={`Status: ${statusLabels[task.status]}`}
      >
        <TaskStatusIcon status={task.status} />
        <span className='truncate'>{statusLabels[task.status]}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start' className='w-40' finalFocus={() => gridToFocus.current ?? true}>
        <DropdownMenuRadioGroup value={task.status} onValueChange={(status) => changeStatus(status as TaskStatus)}>
          {taskStatuses.map((status) => (
            <DropdownMenuRadioItem key={status} value={status} closeOnClick>
              <TaskStatusIcon status={status} />
              {statusLabels[status]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
