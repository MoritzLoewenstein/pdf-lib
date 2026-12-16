// Mirrors shared/flex.ts when an intrinsic sibling makes the available width
// unknowable until layout. Pack before growing; freeze caps per line.
export const flexSource = `#let pdf-lib-lines(items, width, gap, wrap) = {
  let lines = ()
  let start = 0
  while start < items.len() {
    let end = start + 1
    let free = width - items.at(start).base
    while end < items.len() and (not wrap or items.at(end).base + gap <= free + 0.00000001pt) {
      free -= items.at(end).base + gap
      end += 1
    }
    let line = items.slice(start, end)
    let widths = line.map(i => i.base)
    let active = range(line.len()).filter(i => line.at(i).grow > 0)
    while free > 0pt and active.len() > 0 {
      let unit = free / active.map(i => line.at(i).grow).sum()
      let rest = ()
      for i in active {
        let item = line.at(i)
        let room = item.cap - widths.at(i)
        if room <= unit * item.grow {
          free -= room
          widths.at(i) = item.cap
        } else { rest.push(i) }
      }
      if rest.len() == active.len() {
        for i in active { widths.at(i) += unit * line.at(i).grow }
        break
      }
      active = rest
    }
    for (i, item) in line.enumerate() {
      assert(widths.at(i) > item.inset, message: "No width remains for flex item " + str(start + i + 1))
    }
    lines.push((start: start, widths: widths, used: widths.sum() + gap * (widths.len() - 1)))
    start = end
  }
  lines
}
#let pdf-lib-row(lines, cells, gap, vertical, justify, minimum, bounded, fit) = {
  let draw(line, split-row, row-height) = {
    let tracks = ()
    let bodies = ()
    let gutters = ()
    if justify == "center" or justify == "end" {
      tracks.push(1fr); bodies.push([]); gutters.push(0pt)
    }
    for (i, w) in line.widths.enumerate() {
      if i > 0 {
        if justify == "space-between" {
          tracks.push(1fr); bodies.push([])
          gutters.push(gap / 2); gutters.push(gap / 2)
        } else { gutters.push(gap) }
      }
      tracks.push(w)
      bodies.push((cells.at(line.start + i))(w, split-row, row-height))
    }
    if minimum > 0pt and lines.len() == 1 {
      tracks.push(0pt); bodies.push(block(width: 0pt, height: minimum)); gutters.push(0pt)
    }
    if justify == "center" { tracks.push(1fr); bodies.push([]); gutters.push(0pt) }
    grid(columns: tracks, column-gutter: gutters, rows: (if bounded and lines.len() == 1 { 100% } else { auto },), ..bodies)
  }
  let rows = for (index, line) in lines.enumerate() {
    if index > 0 and vertical > 0pt { v(vertical, weak: true) }
    if fit == none or not fit.cells.slice(line.start, count: line.widths.len()).any(x => x) {
      draw(line, false, auto)
    } else { context {
      let start = here()
      let position = start.position()
      let natural = draw(line, false, auto)
      // Start breakable so the first pass cannot move the line and its start to the next page.
      if position == none { draw(line, true, auto) } else if measure(natural, width: fit.width).height <= fit.bottom - position.y {
        natural
      } else if not fit.links { draw(line, true, auto) } else {
        let marker = query(<pdf-lib-row-end>).find(it => it.value == start)
        let height = if marker == none { auto } else {
          let end = marker.location()
          end.position().y - position.y + (end.page() - start.page()) * fit.height
        }
        [#draw(line, true, height)#metadata(start) <pdf-lib-row-end>]
      }
    } }
  }
  if minimum > 0pt and lines.len() > 1 {
    grid(columns: (1fr, 0pt), rows, block(width: 0pt, height: minimum))
  } else { rows }
}
`;

export function relativeWidth(
	value: number | string | undefined,
	available: string,
) {
	if (typeof value === 'number') return `${value}pt`;
	return value?.endsWith('%')
		? `(${available} * ${Number.parseFloat(value) / 100})`
		: available;
}
