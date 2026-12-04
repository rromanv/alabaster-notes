-- Local-only songbook content for the snapshot tests (A3 PLAN.md §9.2). Applied after
-- seed-local.sql by tests and E2E with `wrangler d1 execute --local`; never part of drizzle/ and
-- never applied remotely. IDs are lowercase UUIDs whose first group names the type:
-- 5 song, 6 arrangement, 7 setlist, 8 setlist entry, 9 tag, b song tag, c tombstoned song.
--
-- alice (library …001) and judy (…010) each get 150 songs (every third a Spanish title, 20 drafts),
-- 150 arrangements, 3 setlists, 6 entries (one pointing at a missing arrangement), 4 tags,
-- 8 song tags and 5 tombstoned songs. bob (…002) gets 12 songs of about 59 KB of multi-byte,
-- newline-heavy text, each with an extra `notes` field an A3 client does not know.

WITH RECURSIVE
  n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 150),
  libs(code, id) AS (
    VALUES (1, '20000000-0000-4000-8000-000000000001'), (10, '20000000-0000-4000-8000-000000000010')
  )
INSERT INTO entities (library_id, entity_id, entity_type, revision, data, changed_seq, created_at, updated_at, deleted_at)
SELECT libs.id, printf('%08x-0000-4000-8000-%012x', 0x50000000 + libs.code, n.i), 'song', 1,
  json_object(
    'title', CASE WHEN n.i % 3 = 0 THEN 'Canción de Ñandú ' || n.i ELSE 'Song ' || n.i END,
    'language', CASE WHEN n.i % 3 = 0 THEN 'es' ELSE 'en' END,
    'isFavorite', json(CASE WHEN n.i % 10 = 0 THEN 'true' ELSE 'false' END),
    'isDraft', json(CASE WHEN n.i <= 20 THEN 'true' ELSE 'false' END),
    'isArchived', json('false')
  ),
  1, 1767225600000, 1767225600000 + n.i, NULL
FROM libs, n;

WITH RECURSIVE
  n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 150),
  libs(code, id) AS (
    VALUES (1, '20000000-0000-4000-8000-000000000001'), (10, '20000000-0000-4000-8000-000000000010')
  )
INSERT INTO entities (library_id, entity_id, entity_type, revision, data, changed_seq, created_at, updated_at, deleted_at)
SELECT libs.id, printf('%08x-0000-4000-8000-%012x', 0x60000000 + libs.code, n.i), 'arrangement', 2,
  json_object(
    'songId', printf('%08x-0000-4000-8000-%012x', 0x50000000 + libs.code, n.i),
    'name', 'Original',
    'source', '{title: Song ' || n.i || '}' || char(10) || '[G]Amazing [C]grace, ¿cómo [D]suena?'
  ),
  1, 1767225600000, 1767225600000 + n.i, NULL
FROM libs, n;

WITH RECURSIVE
  n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 8),
  libs(code, id) AS (
    VALUES (1, '20000000-0000-4000-8000-000000000001'), (10, '20000000-0000-4000-8000-000000000010')
  )
INSERT INTO entities (library_id, entity_id, entity_type, revision, data, changed_seq, created_at, updated_at, deleted_at)
SELECT libs.id, printf('%08x-0000-4000-8000-%012x', 0x70000000 + libs.code, n.i), 'setlist', 1,
  json_object('name', 'Sunday ' || n.i), 1, 1767225600000, 1767225600000, NULL
FROM libs, n WHERE n.i <= 3
UNION ALL
SELECT libs.id, printf('%08x-0000-4000-8000-%012x', 0x80000000 + libs.code, n.i), 'setlistEntry', 1,
  json_object(
    'setlistId', printf('%08x-0000-4000-8000-%012x', 0x70000000 + libs.code, ((n.i - 1) % 3) + 1),
    'position', n.i,
    'arrangementId', CASE WHEN n.i = 6
      THEN 'fffffff0-0000-4000-8000-000000000000'
      ELSE printf('%08x-0000-4000-8000-%012x', 0x60000000 + libs.code, n.i) END,
    'keyOverride', CASE WHEN n.i % 2 = 0 THEN 'D' ELSE NULL END,
    'capoOverride', CASE WHEN n.i % 3 = 0 THEN 2 ELSE NULL END
  ),
  1, 1767225600000, 1767225600000, NULL
FROM libs, n WHERE n.i <= 6
UNION ALL
SELECT libs.id, printf('%08x-0000-4000-8000-%012x', 0x90000000 + libs.code, n.i), 'tag', 1,
  json_object('label', CASE n.i WHEN 1 THEN 'Worship' WHEN 2 THEN 'Adoración' WHEN 3 THEN 'Fast' ELSE 'Slow' END),
  1, 1767225600000, 1767225600000, NULL
FROM libs, n WHERE n.i <= 4
UNION ALL
SELECT libs.id, printf('%08x-0000-4000-8000-%012x', 0xb0000000 + libs.code, n.i), 'songTag', 1,
  json_object(
    'songId', printf('%08x-0000-4000-8000-%012x', 0x50000000 + libs.code, n.i),
    'tagId', printf('%08x-0000-4000-8000-%012x', 0x90000000 + libs.code, ((n.i - 1) % 4) + 1)
  ),
  1, 1767225600000, 1767225600000, NULL
FROM libs, n WHERE n.i <= 8
UNION ALL
SELECT libs.id, printf('%08x-0000-4000-8000-%012x', 0xc0000000 + libs.code, n.i), 'song', 3,
  json_object('title', 'Deleted ' || n.i, 'language', NULL, 'isFavorite', json('false'),
    'isDraft', json('false'), 'isArchived', json('false')),
  1, 1767225600000, 1767225600000, 1767225600000 + n.i
FROM libs, n WHERE n.i <= 5;

-- bob: 12 large bodies. Each unit 'ñ€' + newline is 7 bytes of stored JSON but 4 characters, so the
-- byte budget and a character count disagree (A3 PLAN.md §9.2 S4).
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12)
INSERT INTO entities (library_id, entity_id, entity_type, revision, data, changed_seq, created_at, updated_at, deleted_at)
SELECT '20000000-0000-4000-8000-000000000002', printf('%08x-0000-4000-8000-%012x', 0x50000002, n.i), 'song', 1,
  json_object(
    'title', 'Long ' || n.i,
    'language', 'es',
    'isFavorite', json('false'),
    'isDraft', json('false'),
    'isArchived', json('false'),
    'notes', replace(hex(zeroblob(8400)), '00', 'ñ€' || char(10))
  ),
  1, 1767225600000, 1767225600000, NULL
FROM n;

-- One change-log row per entity (deletes for tombstones), then each entity's changed_seq.
INSERT INTO sync_changes (library_id, entity_type, entity_id, revision, change_type, created_at)
SELECT library_id, entity_type, entity_id, revision,
  CASE WHEN deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, updated_at
FROM entities ORDER BY library_id, entity_id;

UPDATE entities SET changed_seq = (
  SELECT max(s.seq) FROM sync_changes s
  WHERE s.library_id = entities.library_id AND s.entity_id = entities.entity_id
);
