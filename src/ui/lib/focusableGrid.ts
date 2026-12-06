const gridSelector = '[data-slot=data-grid-table]'

// The table's grid around `element`, or in it, when it can take the keyboard
// focus. A popup gives the focus back to it after an edit that renders the
// task's row again elsewhere, so the keyboard keeps its place in the table.
export const findFocusableGrid = (element: Element | null): HTMLElement | null => {
  const grid = element?.closest<HTMLElement>(gridSelector) ?? element?.querySelector<HTMLElement>(gridSelector)
  return grid && grid.tabIndex >= 0 ? grid : null
}
