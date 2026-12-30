-- sentinel.db as OpenCandle 0.15 and earlier wrote it, with the sentinel_fts search index.
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sentinel_records (
  id TEXT NOT NULL,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  query TEXT NOT NULL,
  title TEXT,
  text TEXT NOT NULL,
  author TEXT,
  url TEXT NOT NULL,
  published_at TEXT,
  fetched_at TEXT NOT NULL,
  engagement_json TEXT NOT NULL,
  sentiment_score REAL NOT NULL,
  sentiment_confidence REAL NOT NULL,
  sentiment_method TEXT NOT NULL,
  tickers_json TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  UNIQUE(source, source_id, fetched_at)
);

CREATE INDEX IF NOT EXISTS idx_sentinel_source ON sentinel_records(source);
CREATE INDEX IF NOT EXISTS idx_sentinel_fetched_at ON sentinel_records(fetched_at);
CREATE INDEX IF NOT EXISTS idx_sentinel_query ON sentinel_records(query);

CREATE VIRTUAL TABLE IF NOT EXISTS sentinel_fts USING fts5(
  text, title, author, query, source,
  content=sentinel_records,
  content_rowid=rowid
);

CREATE TRIGGER IF NOT EXISTS sentinel_ai AFTER INSERT ON sentinel_records BEGIN
  INSERT INTO sentinel_fts(rowid, text, title, author, query, source)
  VALUES (new.rowid, new.text, new.title, new.author, new.query, new.source);
END;

CREATE TRIGGER IF NOT EXISTS sentinel_ad AFTER DELETE ON sentinel_records BEGIN
  INSERT INTO sentinel_fts(sentinel_fts, rowid, text, title, author, query, source)
  VALUES ('delete', old.rowid, old.text, old.title, old.author, old.query, old.source);
END;

INSERT INTO schema_version (version) VALUES (1);

INSERT INTO sentinel_records VALUES ('row-1', 'twitter', 'tw-1', 'AAPL', NULL, 'bullish on AAPL', '@trader',
  'https://example.com/tw-1', '2026-06-01T11:00:00.000Z', '2026-06-01T12:00:00.000Z', '{"score":10,"replies":null,"shares":null,"views":null}',
  0.3, 0.7, 'keyword', '["AAPL"]', '{}');
INSERT INTO sentinel_records VALUES ('row-2', 'twitter', 'tw-1', 'AAPL', NULL, 'bullish on AAPL', '@trader',
  'https://example.com/tw-1', '2026-06-01T11:00:00.000Z', '2026-06-02T12:00:00.000Z', '{"score":10,"replies":null,"shares":null,"views":null}',
  0.3, 0.7, 'keyword', '["AAPL"]', '{}');
INSERT INTO sentinel_records VALUES ('row-3', 'reddit', 'rd-1', 'AAPL', 'Bank earnings', 'RY.TO isn''t cheap', '@trader',
  'https://example.com/rd-1', '2026-06-01T11:00:00.000Z', '2026-06-03T12:00:00.000Z', '{"score":10,"replies":null,"shares":null,"views":null}',
  0.3, 0.7, 'keyword', '["RY.TO"]', '{"subreddit":"stocks"}');
