PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE alert_check_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    status TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    checked_count INTEGER NOT NULL DEFAULT 0,
    triggered_count INTEGER NOT NULL DEFAULT 0,
    unavailable_count INTEGER NOT NULL DEFAULT 0,
    owner_id TEXT,
    error_json TEXT,
    provider_status_json TEXT
  );
INSERT INTO "alert_check_runs" VALUES(1,'2026-12-26T01:43:09.714Z','2026-12-26T01:43:09.714Z','completed','manual',2,0,0,'manual-tool',NULL,'{"checkedSymbols":["AAPL","AAPL"],"unavailableReasons":{},"providerBudget":{}}');
CREATE TABLE alert_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alert_rule_id INTEGER NOT NULL,
    instrument_id INTEGER,
    observed_value_json TEXT,
    triggered_at TEXT NOT NULL,
    observed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    provider_data_at TEXT,
    source_provider TEXT,
    cache_status TEXT NOT NULL DEFAULT 'live',
    data_delay_ms INTEGER,
    trigger_source TEXT NOT NULL DEFAULT 'manual',
    dedupe_key TEXT,
    status TEXT NOT NULL,
    message TEXT,
    FOREIGN KEY (alert_rule_id) REFERENCES alert_rules(id) ON DELETE CASCADE,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );
CREATE TABLE alert_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_type TEXT NOT NULL,
    scope_id INTEGER,
    instrument_id INTEGER,
    condition_type TEXT NOT NULL,
    condition_version INTEGER NOT NULL,
    condition_json TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    check_interval_seconds INTEGER,
    next_check_at TEXT,
    last_checked_at TEXT,
    last_observed_json TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    retrigger_mode TEXT NOT NULL DEFAULT 'recurring',
    last_condition_state TEXT NOT NULL DEFAULT 'unknown',
    rule_revision INTEGER NOT NULL DEFAULT 1,
    arm_cycle_id INTEGER NOT NULL DEFAULT 1,
    cooldown_seconds INTEGER,
    last_triggered_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );
INSERT INTO "alert_rules" VALUES(1,'instrument',NULL,1,'price_crosses_above',1,'{"threshold":9999,"field":"last_price"}','quote',1,NULL,NULL,'2026-12-26T01:43:09.714Z','{"value":345.67,"field":"last_price","at":"2026-12-26T01:43:09.714Z","observedAt":"2026-12-26T01:43:09.714Z","providerDataAt":null,"sourceProvider":"tradingview","cacheStatus":"live","dataDelayMs":900000,"caveat":"TradingView scanner data may be delayed about 15 minutes and comes from an unofficial endpoint. Observation timestamps are unavailable; freshness is unverified."}','active','recurring','false',1,1,3600,NULL,'2026-12-26T01:43:09.680Z','2026-12-26T01:43:09.714Z');
INSERT INTO "alert_rules" VALUES(2,'instrument',NULL,1,'rsi_threshold',1,'{"period":14,"threshold":99,"direction":"above"}','1d',1,NULL,NULL,'2026-12-26T01:43:09.714Z','{"value":53.05640678161463,"field":"rsi","at":"2026-12-26T01:43:09.714Z","observedAt":"2026-12-26T01:43:09.714Z","providerDataAt":"2026-12-24","sourceProvider":"yahoo","cacheStatus":"live","dataDelayMs":null,"caveat":null}','active','recurring','false',1,1,3600,NULL,'2026-12-26T01:43:09.697Z','2026-12-26T01:43:09.714Z');
CREATE TABLE automation_runner_leases (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    owner_id TEXT NOT NULL,
    owner_kind TEXT NOT NULL,
    acquired_at TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
CREATE TABLE import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    source_label TEXT,
    imported_at TEXT NOT NULL,
    status TEXT NOT NULL,
    raw_metadata_json TEXT
  );
CREATE TABLE import_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    row_type TEXT NOT NULL,
    source_symbol TEXT,
    source_row_id TEXT,
    source_account_ref TEXT,
    normalized_instrument_id INTEGER,
    status TEXT NOT NULL,
    error TEXT,
    source_metadata_json TEXT,
    raw_json TEXT,
    FOREIGN KEY (batch_id) REFERENCES import_batches(id) ON DELETE CASCADE,
    FOREIGN KEY (normalized_instrument_id) REFERENCES instruments(id) ON DELETE SET NULL
  );
CREATE TABLE instrument_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    instrument_id INTEGER NOT NULL,
    source TEXT NOT NULL,
    source_symbol TEXT NOT NULL,
    source_exchange TEXT,
    source_asset_type TEXT,
    source_id TEXT,
    raw_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );
CREATE TABLE instruments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    asset_type TEXT NOT NULL,
    name TEXT,
    exchange TEXT,
    currency TEXT,
    provider TEXT NOT NULL,
    provider_metadata_json TEXT,
    last_resolved_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
INSERT INTO "instruments" VALUES(1,'AAPL','equity',NULL,NULL,'USD','yahoo','{"price":345.67,"volume":12929927,"week52High":360.83,"week52Low":243.42,"timestamp":1798249385484}','2026-12-26T01:43:09.696Z','2026-12-26T01:43:09.406Z','2026-12-26T01:43:09.696Z');
INSERT INTO "instruments" VALUES(2,'VOD.L','equity',NULL,NULL,'GBP','yahoo','{"price":1.2705,"volume":8200319,"week52High":1.3207200000000001,"week52Low":0.9652,"timestamp":1798249389532}','2026-12-26T01:43:09.573Z','2026-12-26T01:43:09.573Z','2026-12-26T01:43:09.573Z');
INSERT INTO "instruments" VALUES(3,'SHIB-USD','crypto',NULL,NULL,'USD','yahoo','{"price":0.00000321,"volume":35223576,"week52High":0.00001,"week52Low":0.000003,"timestamp":1798249389625}','2026-12-26T01:43:09.662Z','2026-12-26T01:43:09.662Z','2026-12-26T01:43:09.662Z');
CREATE TABLE notification_delivery_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    notification_event_id INTEGER NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    attempted_at TEXT NOT NULL,
    completed_at TEXT,
    response_json TEXT,
    error TEXT,
    FOREIGN KEY (notification_event_id) REFERENCES notification_events(id) ON DELETE CASCADE
  );
CREATE TABLE notification_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_type TEXT NOT NULL,
    source_id INTEGER,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    payload_json TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    acknowledged_at TEXT
  );
INSERT INTO "notification_events" VALUES(1,'report_run',1,'info','Daily watchlist report generated','Generated 1 quote(s) with 0 data gap(s).','{"watchlistId":1,"symbols":["AAPL"],"quoteCount":1,"dataGapCount":0}','unread','2026-12-26T01:43:10.009Z',NULL);
CREATE TABLE portfolio_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    portfolio_id INTEGER NOT NULL,
    instrument_id INTEGER NOT NULL,
    quantity REAL NOT NULL,
    avg_cost REAL NOT NULL,
    currency TEXT NOT NULL,
    opened_at TEXT,
    notes TEXT,
    source TEXT,
    source_account_ref TEXT,
    source_lot_id TEXT,
    source_row_id TEXT,
    source_metadata_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (portfolio_id) REFERENCES portfolios(id) ON DELETE CASCADE,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );
INSERT INTO "portfolio_lots" VALUES(1,2,2,1000.0,0.725,'GBP','2026-12-26T01:43:09.574Z',NULL,NULL,NULL,NULL,NULL,NULL,'2026-12-26T01:43:09.574Z','2026-12-26T01:43:09.574Z');
INSERT INTO "portfolio_lots" VALUES(2,1,3,5000000.0,1.234e-05,'USD','2026-12-26T01:43:09.662Z',NULL,NULL,NULL,NULL,NULL,NULL,'2026-12-26T01:43:09.662Z','2026-12-26T01:43:09.662Z');
CREATE TABLE portfolios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    base_currency TEXT NOT NULL DEFAULT 'USD',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
INSERT INTO "portfolios" VALUES(1,'Default','USD',1,'2026-12-26T01:43:04.510Z','2026-12-26T01:43:04.510Z');
INSERT INTO "portfolios" VALUES(2,'London','GBP',0,'2026-12-26T01:43:09.441Z','2026-12-26T01:43:09.441Z');
CREATE TABLE recommendations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workflow_run_id INTEGER NOT NULL,
    recommendation_type TEXT NOT NULL,
    symbol TEXT,
    payload_json TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs(id)
  );
CREATE TABLE report_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    template_id INTEGER,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    status TEXT NOT NULL,
    trigger_type TEXT NOT NULL DEFAULT 'manual',
    scheduled_for TEXT,
    owner_id TEXT,
    artifact_path TEXT,
    summary_json TEXT,
    errors_json TEXT,
    FOREIGN KEY (template_id) REFERENCES report_templates(id) ON DELETE SET NULL
  );
INSERT INTO "report_runs" VALUES(1,1,'2026-12-26T01:43:10.008Z','2026-12-26T01:43:10.009Z','completed','manual',NULL,NULL,NULL,'{"watchlistId":1,"symbols":["AAPL"],"quoteCount":1,"dataGapCount":0,"text":"**Daily Watchlist Report**\nGenerated: 2026-12-26T01:43:10.008Z\nTarget watchlist: Default\n\nQuote freshness\n  AAPL: $345.67 as of 2026-12-26T01:43:05.484Z\n\nMajor movers\n  AAPL: +0.95% to $345.67\n\nRecent alerts\n  0 recorded alert event(s).\n\nData gaps\n  None."}','[]');
CREATE TABLE report_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    report_type TEXT NOT NULL,
    cadence TEXT NOT NULL,
    timezone TEXT NOT NULL,
    local_time TEXT NOT NULL,
    config_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at TEXT,
    next_run_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
INSERT INTO "report_templates" VALUES(1,'Morning watchlist','watchlist_daily','daily','Pacific/Auckland','07:30','{"targets":{"default_watchlist":true}}',1,'2026-12-26T01:43:10.008Z','2026-12-27T18:30:00.000Z','2026-12-26T01:43:09.980Z','2026-12-26T01:43:10.008Z');
CREATE TABLE schema_version (
    version INTEGER NOT NULL
  );
INSERT INTO "schema_version" VALUES(9);
CREATE TABLE tool_defaults (
    tool_name TEXT NOT NULL,
    param_path TEXT NOT NULL,
    value_json TEXT NOT NULL,
    set_at TEXT NOT NULL,
    PRIMARY KEY (tool_name, param_path)
  );
INSERT INTO "tool_defaults" VALUES('get_reddit_sentiment','__enabled','false','2026-12-26T01:43:10.634Z');
CREATE TABLE user_preferences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    namespace TEXT NOT NULL DEFAULT 'global',
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    confidence TEXT DEFAULT 'medium',
    source TEXT DEFAULT 'explicit',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(namespace, key)
  );
INSERT INTO "user_preferences" VALUES(1,'global','risk_profile','"aggressive"','high','inferred','2026-12-26T01:43:07.002Z','2026-12-26T01:43:07.002Z');
CREATE TABLE watchlist_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    watchlist_id INTEGER NOT NULL,
    instrument_id INTEGER NOT NULL,
    source TEXT,
    source_row_id TEXT,
    source_metadata_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(watchlist_id, instrument_id),
    FOREIGN KEY (watchlist_id) REFERENCES watchlists(id) ON DELETE CASCADE,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );
INSERT INTO "watchlist_items" VALUES(1,2,1,NULL,NULL,NULL,'2026-12-26T01:43:09.407Z','2026-12-26T01:43:09.407Z');
INSERT INTO "watchlist_items" VALUES(2,1,1,NULL,NULL,NULL,'2026-12-26T01:43:09.425Z','2026-12-26T01:43:09.425Z');
CREATE TABLE watchlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(name)
  );
INSERT INTO "watchlists" VALUES(1,'Default',1,'2026-12-26T01:43:04.509Z','2026-12-26T01:43:04.509Z');
INSERT INTO "watchlists" VALUES(2,'Tech',0,'2026-12-26T01:43:09.388Z','2026-12-26T01:43:09.388Z');
CREATE TABLE workflow_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    step_index INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT,
    timestamp TEXT NOT NULL
  );
CREATE TABLE workflow_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    workflow_type TEXT NOT NULL,
    input_slots_json TEXT,
    resolved_slots_json TEXT,
    defaults_used_json TEXT,
    output_summary TEXT,
    created_at TEXT NOT NULL,
    turn_type TEXT NOT NULL DEFAULT 'workflow'
  );
INSERT INTO "workflow_runs" VALUES(1,'01a2b004-0958-75ab-a7a7-0d6ec8170323','fallback','{"symbols":["AAPL"]}','{}','[]',NULL,'2026-12-26T01:43:05.356Z','agent_task');
INSERT INTO "workflow_runs" VALUES(2,'01a2b004-0958-75ab-a7a7-0d6ec8170323','fallback','{"symbols":[],"riskProfile":"aggressive"}','{"risk_profile":"aggressive"}','[]',NULL,'2026-12-26T01:43:07.002Z','agent_task');
INSERT INTO "workflow_runs" VALUES(3,'01a2b004-0958-75ab-a7a7-0d6ec8170323','fallback','{"symbols":[],"assetScope":"fund_focused","compareMetrics":["interest_rates"]}','{}','[]',NULL,'2026-12-26T01:43:07.380Z','agent_task');
INSERT INTO "workflow_runs" VALUES(4,'01a2b004-1800-75ab-a7a7-0d70314414b9','fallback','{"symbols":[]}','{}','[]',NULL,'2026-12-26T01:43:08.982Z','agent_task');
CREATE INDEX idx_workflow_events_run_id ON workflow_events(run_id);
CREATE INDEX idx_instruments_symbol ON instruments(symbol);
CREATE UNIQUE INDEX idx_instruments_provider_identity
    ON instruments(provider, symbol, asset_type, IFNULL(exchange, ''));
CREATE UNIQUE INDEX idx_instrument_aliases_source_id
    ON instrument_aliases(source, source_id)
    WHERE source_id IS NOT NULL;
CREATE UNIQUE INDEX idx_instrument_aliases_source_symbol
    ON instrument_aliases(source, source_symbol, IFNULL(source_exchange, ''), IFNULL(source_asset_type, ''))
    WHERE source_id IS NULL;
CREATE UNIQUE INDEX idx_watchlists_one_default
    ON watchlists(is_default)
    WHERE is_default = 1;
CREATE INDEX idx_watchlist_items_source_row
    ON watchlist_items(source, source_row_id)
    WHERE source IS NOT NULL AND source_row_id IS NOT NULL;
CREATE UNIQUE INDEX idx_portfolios_one_default
    ON portfolios(is_default)
    WHERE is_default = 1;
CREATE INDEX idx_portfolio_lots_source_row
    ON portfolio_lots(source, source_row_id)
    WHERE source IS NOT NULL AND source_row_id IS NOT NULL;
CREATE INDEX idx_portfolio_lots_source_lot
    ON portfolio_lots(source, source_lot_id)
    WHERE source IS NOT NULL AND source_lot_id IS NOT NULL;
CREATE UNIQUE INDEX idx_alert_events_dedupe
    ON alert_events(dedupe_key)
    WHERE dedupe_key IS NOT NULL;
CREATE UNIQUE INDEX idx_import_rows_batch_source_row
    ON import_rows(batch_id, source_row_id)
    WHERE source_row_id IS NOT NULL;
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('watchlists',2);
INSERT INTO "sqlite_sequence" VALUES('portfolios',2);
INSERT INTO "sqlite_sequence" VALUES('workflow_runs',4);
INSERT INTO "sqlite_sequence" VALUES('user_preferences',1);
INSERT INTO "sqlite_sequence" VALUES('instruments',3);
INSERT INTO "sqlite_sequence" VALUES('watchlist_items',2);
INSERT INTO "sqlite_sequence" VALUES('portfolio_lots',2);
INSERT INTO "sqlite_sequence" VALUES('alert_rules',2);
INSERT INTO "sqlite_sequence" VALUES('alert_check_runs',1);
INSERT INTO "sqlite_sequence" VALUES('report_templates',1);
INSERT INTO "sqlite_sequence" VALUES('report_runs',1);
INSERT INTO "sqlite_sequence" VALUES('notification_events',1);
COMMIT;
