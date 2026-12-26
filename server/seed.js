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

// Insert the entire layout only for a newly created event. Re-running a seed
// must not silently resurrect seats removed or repriced by an organizer.
export async function seedConcerts(client) {
  let inserted = 0
  for (const [id, name, performer, start, city, venue, duration, genre, featured, description] of concerts) {
    const result = await client.query(
      `INSERT INTO concerts
        (id,name,performer,starts_at,city,venue,duration_minutes,genre,featured,description,artwork,trending,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'published')
       ON CONFLICT (id) DO NOTHING`,
      [
        id,
        name,
        performer,
        Date.parse(start + ':00+05:30'),
        city,
        venue,
        duration,
        genre,
        Boolean(featured),
        description,
        '/art/' + id + '.webp',
        ['electric-horizon', 'bass-republic', 'echoes-unplugged'].includes(id),
      ],
    )
    if (!result.rowCount) continue
    inserted++
    for (const [rows, category, price] of sections) {
      await client.query(
        `INSERT INTO seats (concert_id,id,row,number,category,price)
         SELECT $1, r || n::text, r, n, $3, $4
         FROM unnest($2::text[]) AS r CROSS JOIN generate_series(1,12) AS n`,
        [id, [...rows], category, price],
      )
    }
  }
  return inserted
}
