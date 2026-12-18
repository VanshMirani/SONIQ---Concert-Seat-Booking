import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const defaultPath = fileURLToPath(new URL('../data/soniq.sqlite', import.meta.url))
const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')

const users = [
  [1, 'Vansh Mirani', 'vansh@soniq.example', '+91 ••••• ••271'],
  [2, 'Richa Rupareliya', 'richa@soniq.example', '+91 ••••• ••538'],
  [3, 'Rajveer Gill', 'rajveer@soniq.example', '+91 ••••• ••649'],
]

const concerts = [
  [
    'neon-nights',
    'Neon Nights',
    'Nova Vale',
    '2027-02-27T19:00',
    'Ahmedabad',
    'GIFT City Grounds',
    150,
    'Electronic',
    1,
    'Nova Vale brings a wall of modular synths to Ahmedabad for one night under the stars. The set builds from slow, shimmering loops into a full live electronic show, with a canopy of lasers moving in time with the crowd.',
  ],
  [
    'electric-horizon',
    'Electric Horizon',
    'Atlas Nine',
    '2027-03-13T18:30',
    'Mumbai',
    'Jio World Garden',
    180,
    'EDM',
    1,
    'Catch the last of the Mumbai sun with Atlas Nine. The duo opens with a sunset house set before switching to the soaring melodies and festival drops of their new live show.',
  ],
  [
    'midnight-frequencies',
    'Midnight Frequencies',
    'Mira Sol',
    '2027-03-20T20:00',
    'New Delhi',
    'The Piano Man',
    120,
    'R&B',
    1,
    'Mira Sol takes the stage with a four-piece band for an intimate evening of velvet vocals and deep grooves. Hear stripped-back versions of her early singles alongside unreleased songs from her next record.',
  ],
  [
    'bass-republic',
    'Bass Republic',
    'District 808',
    '2027-04-03T19:30',
    'Bengaluru',
    'NICE Grounds',
    165,
    'Hip-Hop',
    0,
    'Bengaluru’s District 808 brings its underground cyphers out into the open. Expect a rotating cast of MCs, live beatmaking and a closing freestyle built from audience requests.',
  ],
  [
    'echoes-unplugged',
    'Echoes Unplugged',
    'Aara Sen',
    '2027-04-17T18:00',
    'Hyderabad',
    'Shilparamam',
    105,
    'Acoustic',
    0,
    'Join Aara Sen for an acoustic evening in the gardens of Shilparamam. A small string ensemble accompanies her fingerpicked guitar as she shares the stories behind her most personal songs.',
  ],
  [
    'beyond-the-sound',
    'Beyond The Sound',
    'The Static Lines',
    '2027-05-01T19:00',
    'Pune',
    'Mahalaxmi Lawns',
    135,
    'Indie Rock',
    0,
    'The Static Lines close their India tour on the lawns in Pune. Sing along to jangling guitar anthems, hear the new album live and stay for an encore picked by the crowd.',
  ],
]

const sections = [
  ['AB', 'VIP', 499900],
  ['CDE', 'Premium', 299900],
  ['FGH', 'Gold', 199900],
  ['IJ', 'Silver', 99900],
]

function seed(db) {
  const addUser = db.prepare(
    'INSERT INTO users (id, name, email, phone) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
  )
  for (const user of users) addUser.run(...user)
  const addConcert = db.prepare(`
    INSERT INTO concerts (id, name, performer, starts_at, city, venue, duration_minutes, genre, featured, description, artwork)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
  const addSeat = db.prepare(`
    INSERT INTO seats (concert_id, id, row, number, category, price)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(concert_id, id) DO NOTHING`)

  for (const [id, name, performer, start, ...details] of concerts) {
    addConcert.run(id, name, performer, Date.parse(start + ':00+05:30'), ...details, '/art/' + id + '.webp')
    for (const [rows, category, price] of sections) {
      for (const row of rows) {
        for (let number = 1; number <= 12; number++) {
          addSeat.run(id, row + number, row, number, category, price)
        }
      }
    }
  }
}

// DatabaseSync callbacks must stay synchronous. Never hold the writer lock over I/O.
export function transaction(db, write, callback) {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
  try {
    const result = callback()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction !== false) db.exec('ROLLBACK')
    throw error
  }
}

export function openDatabase(path = defaultPath) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;')
    transaction(db, true, () => {
      db.exec(schema)
      seed(db)
    })
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
