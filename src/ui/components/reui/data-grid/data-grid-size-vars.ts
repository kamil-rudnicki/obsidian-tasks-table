// Column and header ids become part of the CSS custom property names that
// carry their widths, and cells read them back through var(). An id that is
// not a CSS identifier, like "field:source" or "agent 2026-06-14", makes the
// var() invalid, so the browser drops that width and table-layout: fixed
// shares the space equally between all such columns. Every character outside
// [A-Za-z0-9-] is written as _<hex code>_, so distinct ids keep distinct names.
const toCssIdent = (id: string) =>
  id.replace(
    /[^A-Za-z0-9-]/gu,
    (char) => `_${char.codePointAt(0)?.toString(16) ?? ""}_`
  )

export function getDataGridColumnSizeVarName(columnId: string) {
  return `--col-${toCssIdent(columnId)}-size`
}

export function getDataGridHeaderSizeVarName(headerId: string) {
  return `--header-${toCssIdent(headerId)}-size`
}
