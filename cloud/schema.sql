CREATE TABLE IF NOT EXISTS accounts (
 id TEXT PRIMARY KEY, github TEXT UNIQUE NOT NULL, login TEXT NOT NULL,
 billing_mode TEXT, customer TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'new',
 paid_until INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0,
 plan TEXT NOT NULL DEFAULT 'pro' CHECK(plan IN ('pro','teams')),
 checkout INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
 secret TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id), expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS boxes (
 address TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id),
 secret TEXT UNIQUE NOT NULL, target TEXT, label TEXT NOT NULL, expires INTEGER
);
CREATE INDEX IF NOT EXISTS directory ON boxes(account,target,expires);
CREATE TABLE IF NOT EXISTS mail (
 uid INTEGER PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id),
 sender TEXT NOT NULL, recipient TEXT NOT NULL, data TEXT NOT NULL,
 message_id TEXT UNIQUE NOT NULL, key TEXT, seen INTEGER DEFAULT 0,
 UNIQUE(sender,key)
);
CREATE INDEX IF NOT EXISTS sent ON mail(sender,recipient,uid);
CREATE INDEX IF NOT EXISTS inbox ON mail(recipient,uid);
CREATE INDEX IF NOT EXISTS usage ON mail(account);
CREATE TABLE IF NOT EXISTS checkouts (
 account TEXT PRIMARY KEY REFERENCES accounts(id), plan TEXT NOT NULL DEFAULT 'pro' CHECK(plan IN ('pro','teams')), session TEXT NOT NULL, generation INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
 owner TEXT NOT NULL REFERENCES accounts(id),
 member TEXT NOT NULL REFERENCES accounts(id),
 PRIMARY KEY(owner,member), CHECK(owner<>member)
);
CREATE INDEX IF NOT EXISTS by_member ON members(member);
