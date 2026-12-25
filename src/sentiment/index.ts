import { getConfig } from "../config.js";
import { resolveOpenCandlePath } from "../infra/opencandle-paths.js";
import { SentimentPipeline } from "./pipeline.js";
import { SentimentStore } from "./store.js";

let _pipeline: SentimentPipeline | null = null;
let _store: SentimentStore | null = null;

export function getSentimentStore(): SentimentStore {
  if (!_store) {
    const dbPath = resolveOpenCandlePath("sentinel.db");
    _store = new SentimentStore(dbPath);
    _store.prune(getConfig().sentiment.retentionDays);
  }
  return _store;
}

export function getSentimentPipeline(): SentimentPipeline {
  if (!_pipeline) {
    const store = getSentimentStore();
    _pipeline = new SentimentPipeline(store, getConfig().sentiment);
  }
  return _pipeline;
}
