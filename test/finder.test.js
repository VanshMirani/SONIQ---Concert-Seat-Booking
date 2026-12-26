import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bankLengths, findBlock } from '../src/seat-finder.js'

function row(letter = 'A', length = 12, price = 10000) {
  return Array.from({ length }, (_, i) => ({
    id: letter + (i + 1),
    row: letter,
    number: i + 1,
    status: 'available',
    price,
  }))
}
test('adjacent suggestions use the nearest row, then centre, including the rounded fee', () => {
  const seats = [...row(), ...row('B', 12, 5000)]
  assert.deepEqual(findBlock(seats, 2, 21000), ['A6', 'A7'])
  assert.deepEqual(findBlock(seats, 2, 20999), ['B6', 'B7'])
  assert.deepEqual(findBlock(seats, 2, 10499), [])
  assert.deepEqual(findBlock(row('Z', 1, 11), 1, 11), [])
})
test('suggestions never cross aisles or take sold or held inventory', () => {
  const seats = row()
  for (const [i, seat] of seats.entries())
    if (i !== 3 && i !== 4) seat.status = ['booked', 'mine', 'held'][i % 3]
  assert.deepEqual(findBlock(seats, 2, Infinity), [])
  assert.deepEqual(findBlock(seats, 1, Infinity), ['A5'])
  assert.deepEqual(findBlock(row(), 5, Infinity), [])
})
test('custom row lengths, maximum group size and missing budget are respected', () => {
  assert.deepEqual(bankLengths(13), [4, 5, 4])
  assert.deepEqual(findBlock(row('D', 8), 6, Infinity), ['D2', 'D3', 'D4', 'D5', 'D6', 'D7'])
  for (const quantity of [-1, 0, 1.5, 7]) assert.deepEqual(findBlock(row(), quantity, Infinity), [])
})
