import { SentimentPipeline } from "../../src/sentiment/pipeline.js";
import { SentimentStore } from "../../src/sentiment/store.js";
import { SENTIMENT_CONFIG } from "../helpers/sentiment-config.js";

/** Replaces the on-disk sentiment singletons, for a `vi.mock` of src/sentiment/index.js. */
export function inMemorySentiment() {
  const store = new SentimentStore(":memory:");
  const pipeline = new SentimentPipeline(store, SENTIMENT_CONFIG);
  return { getSentimentPipeline: () => pipeline, getSentimentStore: () => store };
}
