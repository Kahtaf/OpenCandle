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
    const config = getConfig();
    _store.prune(config.sentiment?.retentionDays ?? 30);
  }
  return _store;
}

export function getSentimentPipeline(): SentimentPipeline {
  if (!_pipeline) {
    const store = getSentimentStore();
    const config = getConfig();
    const sentimentConfig = config.sentiment;
    if (!sentimentConfig) throw new Error("Sentiment configuration is missing.");
    _pipeline = new SentimentPipeline(store, sentimentConfig);
  }
  return _pipeline;
}
