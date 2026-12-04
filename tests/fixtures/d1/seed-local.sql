-- Local-only test data (PLAN.md §8). Applied by tests and `pnpm db:seed:local` with
-- `wrangler d1 execute --local`; never part of drizzle/ and never applied remotely.
-- Mock identities use the URN issuer; judy is pre-linked to the test Access issuer.

INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000001', 'alice@example.test', 'active', 1767225600000, 1767225600000);
INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000002', 'bob@example.test', 'active', 1767225600000, 1767225600000);
INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000003', 'carol@example.test', 'disabled', 1767225600000, 1767225600000);
INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000004', 'dave@example.test', 'active', 1767225600000, 1767225600000);
INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000005', 'erin@example.test', 'active', 1767225600000, 1767225600000);
INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000006', 'frank@example.test', 'active', 1767225600000, 1767225600000);
INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000007', 'grace@example.test', 'active', 1767225600000, 1767225600000);
INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000008', 'heidi@example.test', 'active', 1767225600000, 1767225600000);
INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000009', 'ivan@example.test', 'active', 1767225600000, 1767225600000);
INSERT INTO users (id, email, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-000000000010', 'judy@example.test', 'active', 1767225600000, 1767225600000);

INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Alice songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'Bob songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 'Carol songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000004', 'Dave songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005', 'Erin songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000006', 'Frank songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000007', 'Grace songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000008', 'Heidi songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000009', '10000000-0000-4000-8000-000000000009', 'Ivan songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000010', '10000000-0000-4000-8000-000000000010', 'Judy songbook', 1767225600000, 1767225600000, NULL);
INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES ('20000000-0000-4000-8000-000000000099', '10000000-0000-4000-8000-000000000010', 'Judy old songbook', 1767225600000, 1767225600000, 1767225600000);

INSERT INTO user_identities (id, user_id, issuer, subject, email, created_at) VALUES ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'urn:alabaster:local-mock', 'alice', 'alice@example.test', 1767225600000);
INSERT INTO user_identities (id, user_id, issuer, subject, email, created_at) VALUES ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'urn:alabaster:local-mock', 'bob', 'bob@example.test', 1767225600000);
INSERT INTO user_identities (id, user_id, issuer, subject, email, created_at) VALUES ('30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 'urn:alabaster:local-mock', 'carol', 'carol@example.test', 1767225600000);
INSERT INTO user_identities (id, user_id, issuer, subject, email, created_at) VALUES ('30000000-0000-4000-8000-000000000010', '10000000-0000-4000-8000-000000000010', 'https://alabaster-test.cloudflareaccess.com', 'judy-sub', 'judy@example.test', 1767225600000);
