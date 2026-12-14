ALTER TABLE accounts ADD COLUMN plan TEXT NOT NULL DEFAULT 'pro' CHECK(plan IN ('pro','teams'));
ALTER TABLE checkouts ADD COLUMN plan TEXT NOT NULL DEFAULT 'pro' CHECK(plan IN ('pro','teams'));
CREATE TABLE members (
 owner TEXT NOT NULL REFERENCES accounts(id),
 member TEXT NOT NULL REFERENCES accounts(id),
 PRIMARY KEY(owner,member), CHECK(owner<>member)
);
CREATE INDEX by_member ON members(member);
