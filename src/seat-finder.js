// Aisles divide larger rows into three banks. Never describe seats across
// an aisle as adjacent. Small rows are kept together.
export function bankLengths(size) {
  if (size <= 8) return [size]
  const side = Math.floor(size / 3)
  return [side, size - side * 2, side]
}
export function findBlock(seats, quantity, budget) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 6 || budget < 0 || Number.isNaN(budget))
    return []
  const rows = Map.groupBy(seats, (s) => s.row)
  const candidates = []
  for (const row of rows.values()) {
    let start = 0
    for (const size of bankLengths(row.length)) {
      for (let i = start; i <= start + size - quantity; i++) {
        const group = row.slice(i, i + quantity)
        if (group.some((s) => s.status !== 'available')) continue
        const subtotal = group.reduce((total, s) => total + s.price, 0)
        if (subtotal + Math.round(subtotal * 0.05) > budget) continue
        candidates.push({ group, distance: Math.abs(i + quantity / 2 - row.length / 2) })
      }
      start += size
    }
    if (candidates.length) break
  }
  return candidates.sort((a, b) => a.distance - b.distance)[0]?.group.map((s) => s.id) || []
}
