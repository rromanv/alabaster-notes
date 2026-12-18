-- Local E2E only: a short-lived allocation for Alice on a new, empty D1 clone.
INSERT INTO sync_v2_control VALUES (
  '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
  'ready', (unixepoch() + 600) * 1000, 50000, 10000000, 2500000, 50000, 1
);
INSERT INTO sync_v2_heads VALUES ('20000000-0000-4000-8000-000000000001', 0, 0, 0);
