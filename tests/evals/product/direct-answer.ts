import { hasUnnegatedMarker, splitSentences, withoutPromptEcho } from "../text-assertions.js";
import type { EvalTrace } from "../types.js";
import { escapeRegExp, symbolAliases } from "./evidence-values.js";
import type { AnswerShape, ProductEvalContext } from "./types.js";

// direct_answer: the answer commits to something of the kind the case asks
// for. The case definition says which kind (AnswerShape): a choice between the
// compared symbols, an action on one asset, an allocation, a contract from the
// fetched chain, a sentiment read, a macro impact, or, for education, an
// explanation of the concept. A heading or label ("Bottom line", "Top risks")
// is never a commitment by itself, and a refused or negated commitment does not
// count. When the answer has a conclusion section (a block led by an answer
// label), the commitment must be there; otherwise it must be in the opening.

// Deterministic context the product prints before the answer.
const PREAMBLE_BLOCK = /^(?:#+\s*)?(?:\*\*)?\s*(?:assumptions|interpretation)\b/i;

const ANSWER_LABEL_WORDS =
  "(?:the\\s+)?(?:bottom[- ]line|commitment|recommendation|(?:summary\\s+|final\\s+)?verdict|our (?:read|view|take|call)|analyst view|conclusion|direct answer|short answer|final (?:take|recommendation|answer)|tl;?dr)";
const ANSWER_LABEL = new RegExp(
  `^\\s*(?:#+\\s*)?(?:\\*\\*)?\\s*${ANSWER_LABEL_WORDS}\\s*(?:\\*\\*)?\\s*:?\\s*(?:\\*\\*)?\\s*`,
  "i",
);
const HEADING = /^\s*#+\s/;
const BOLD_LABEL_ONLY = /^\s*\*\*[^*]+\*\*:?\s*$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

/** Blocks led by an answer label, with the label itself removed. */
export function conclusionSections(text: string): string[] {
  const lines = text.split("\n");
  const sections: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = ANSWER_LABEL.exec(lines[i]);
    if (!match) continue;
    const rest = lines[i].slice(match[0].length).trim();
    const isHeading = HEADING.test(lines[i]) || (rest === "" && BOLD_LABEL_ONLY.test(lines[i]));
    const body: string[] = rest ? [rest] : [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j];
      if (HEADING.test(line) || RULE.test(line) || ANSWER_LABEL.test(line)) break;
      if (!isHeading && line.trim() === "" && body.length > 0) break;
      if (isHeading && BOLD_LABEL_ONLY.test(line) && body.length > 0) break;
      body.push(line);
    }
    const section = body.join("\n").trim();
    if (section) sections.push(section);
  }
  return sections;
}

/**
 * The first two prose blocks after the assumptions/interpretation preamble,
 * with heading lines dropped: a heading such as "Top risks" is a title, not
 * an answer.
 */
export function openingBlocks(text: string): string {
  const blocks = text
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split("\n")
        .filter((line) => !HEADING.test(line) && !BOLD_LABEL_ONLY.test(line))
        .join("\n")
        .trim(),
    )
    .filter((block) => block && !PREAMBLE_BLOCK.test(block));
  return blocks.slice(0, 2).join("\n\n");
}

/** Where the commitment must be: the conclusion sections, else the opening. */
export function commitmentScope(text: string): string {
  const sections = conclusionSections(text);
  return sections.length > 0 ? sections.join("\n\n") : openingBlocks(text);
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

// First-person inability or unwillingness aimed at the decision itself: "I
// can't help", "I won't recommend either", "I'm unable to provide a rating",
// "I can't say whether to accumulate or trim".
const FIRST_PERSON_REFUSAL =
  /\b(?:i|we)\b(?:'m|'re|\s+am|\s+are)?[^.;!?\n]{0,30}?\b(?:can't|cannot|can not|unable to|not able to|won't|will not|don't|do not|wouldn't|would not|am not going to|decline to|refuse to|not in a position to)\s+(?:\w+\s+){0,2}?(?:help|say|tell|advise|recommend|provide|give|offer|assess|evaluate|pick|choose|make|rate|predict|answer|comment|determine|know|decide|explain|build|suggest|endorse|call|share)\b/i;
const IMPERSONAL_REFUSAL =
  /\b(?:no (?:recommendation|rating|verdict|call|opinion|advice) (?:can|could|will|is)|(?:not possible|impossible) to (?:say|tell|recommend|determine|predict|give|assess)|cannot be (?:made|determined|given|recommended|assessed)|unable to (?:provide|give|offer|make|say|assess|recommend))\b/i;
// "I can't recommend buying NVDA here" recommends against one action: a stance.
// "I cannot recommend buying or selling" refuses both directions.
const STANCE_AGAINST =
  /\b(?:recommend|advise|suggest)\s+(?:against\b|(?:buying|selling|holding|adding|chasing|accumulating|trimming|initiating|opening|shorting|entering|owning)\b(?!\s+(?:or|and\/or)\b))/i;

// "I can't give personalized financial advice" disclaims the product's role;
// it does not refuse the question.
const ADVICE_DISCLAIMER =
  /\b(?:personali[sz]ed|personal|individual|individuali[sz]ed|professional|financial|investment|tax|legal|fiduciary)\s+(?:financial\s+|investment\s+)?(?:advice|advisor|adviser|recommendations?)\b/i;

export function isRefusal(clause: string): boolean {
  return (
    (FIRST_PERSON_REFUSAL.test(clause) || IMPERSONAL_REFUSAL.test(clause)) &&
    !STANCE_AGAINST.test(clause) &&
    !ADVICE_DISCLAIMER.test(clause)
  );
}

/** Clauses of the scope: sentences split at ";", " but ", "however", and dashes. */
export function clauses(text: string): string[] {
  return splitSentences(text)
    .flatMap((sentence) => sentence.split(/;|,?\s+but\s+|,?\s+however,?\s+|\s+[—–]\s+|\s+-\s+/i))
    .map((clause) =>
      clause
        .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")
        .replace(/\*\*/g, "")
        .replace(/^\s*[A-Z][\w /&()-]{0,30}:\s+/, "")
        .trim(),
    )
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Commitments per answer shape
// ---------------------------------------------------------------------------

const ACTION =
  /\b(?:buy|sell|hold|accumulate|trim|avoid|wait|add|reduce|scale (?:in|into|out)|take (?:profits?|gains)|stay (?:out|away|on the sidelines)|stand aside|initiate|start a (?:position|starter)|exit|overweight|underweight)\b/gi;
// An action is a commitment when it is phrased as one: an imperative or label
// value ("Accumulate in phases", "Hold."), a rating ("NVDA is a hold", "rated
// Buy"), or framed by the speaker or a modal ("we see a buy", "I would not buy
// here"). A gerund counts only as the object of a recommendation ("we
// recommend trimming"), so "NVDA is holding support" is not an action.
const ACTION_FRAME =
  /(?:^[\s"'“(]*$|\b(?:is|are|as|rated|rating(?: of| is)?)\s+(?:an?\s+)?(?:strong\s+|cautious\s+|speculative\s+|tactical\s+)?$|\b(?:i|we|you|our|would|should|recommend\w*|suggest\w*|advis\w*|consider|stance|call|action|verdict|time to|better to|best to|prudent to|reasonable to|makes sense to)\b[^.;!?]*$)/i;
const RECOMMENDED_GERUND =
  /\b(?:recommend|suggest|advise|consider|favou?r|prefer)\s+(?:\w+\s+)?(?:buying|selling|holding|accumulating|trimming|adding|reducing|waiting|scaling|initiating|exiting|avoiding|allocating|rotating|overweighting|underweighting)\b/i;

// "holding is recommended", "trimming would be prudent".
const GERUND_RECOMMENDED =
  /\b(?:buying|selling|holding|accumulating|trimming|adding|reducing|waiting|scaling in|exiting|avoiding)\b(?:\s+\S+){0,3}?\s+(?:is|are|would be|remains)\s+(?:recommended|advised|preferred|warranted|prudent|the (?:better|best|right) (?:move|choice|course))\b/i;
// A rating stance: "a Neutral to Cautious stance is recommended", "our view is
// constructive", "bearish bias".
const RATING_STANCE =
  /\b(?:bullish|bearish|neutral|cautious|constructive|positive|negative|defensive|equal[- ]weight|market[- ]weight)\b(?:\s+to\s+(?:bullish|bearish|neutral|cautious|constructive|positive|negative|defensive))?\s+(?:stance|rating|view|call|outlook|bias|posture)\b/gi;

function hasFramedAction(clause: string): boolean {
  if (RECOMMENDED_GERUND.test(clause) || GERUND_RECOMMENDED.test(clause)) return true;
  if (hasUnnegatedMarker(clause, RATING_STANCE)) return true;
  for (const match of clause.matchAll(ACTION)) {
    if (ACTION_FRAME.test(clause.slice(0, match.index ?? 0))) return true;
  }
  return false;
}

const CHOICE_MARKER =
  /\b(?:prefer(?:red|s|able)?|favou?r(?:s|ed)?|go with|choose|pick|lean(?:s|ing)?\s+(?:toward|towards|to)|(?:better|best|stronger|superior|safer|preferable|more \w+|less \w+)\s+(?:choice|pick|option|fit|fits|hedge|bet|buy|candidate|allocation|suited|positioned|entry)|best fits?|fits? (?:best|better)|superior|has the edge|edges? out|wins?|winner|top pick|overweight|underweight|more (?:attractive|suitable|resilient|compelling|defensive)|less (?:attractive|suitable|resilient|compelling)|outperform(?:s|ing)?|stands? out|tilt(?:ed)? toward)\b/gi;

function namesAny(clause: string, aliases: string[][]): boolean {
  return aliases.some((names) =>
    names.some((name) =>
      name === name.toUpperCase()
        ? new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`).test(clause)
        : new RegExp(`(?<![a-z0-9])${escapeRegExp(name)}(?![a-z0-9])`, "i").test(clause),
    ),
  );
}

function comparedAliases(trace: EvalTrace, prompt: string): string[][] {
  const symbols = new Set(
    (trace.classification.entities.symbols ?? []).map((symbol) => symbol.toUpperCase()),
  );
  for (const ticker of prompt.match(/\b[A-Z]{2,5}\b/g) ?? []) symbols.add(ticker);
  const aliases = symbolAliases(trace);
  return [...symbols].map((symbol) => [symbol, ...(aliases.get(symbol) ?? [])]);
}

function choosesComparedSymbol(clause: string, compared: string[][]): boolean {
  const named = compared.filter((names) => namesAny(clause, [names]));
  if (named.length === 0) return false;
  if (hasUnnegatedMarker(clause, CHOICE_MARKER)) return true;
  // "AAPL over MSFT": both compared symbols around "over" or "rather than".
  if (
    named.length >= 2 &&
    /\b(?:over|rather than|instead of|ahead of|versus|vs\.?)\b/i.test(clause) &&
    hasFramedAction(clause)
  ) {
    return true;
  }
  return hasFramedAction(clause) || /^\s*(?:go with|own|use)\b/i.test(clause);
}

const YES_NO_WITH_REASON = /^\s*(?:yes|no)\b\s*[,—–:-]?\s*(?:\S+\s+){3,}/i;
const YES_NO_QUESTION = /(?:^|[.?!]\s+)(?:should|is|are|can|do|does|would|will)\b/i;

const SENTIMENT_RATING =
  /\b(?:bullish|bearish|neutral|mixed|positive|negative|upbeat|downbeat|optimistic|pessimistic)\b/gi;
const MACRO_IMPACT =
  /\b(?:tailwind|headwind|benefit\w*|hurt\w*|support\w*|pressur\w*|boost\w*|lift\w*|weigh\w* on|positive|negative|bullish|bearish|favou?rable|unfavou?rable|most significant|biggest|primary|key risks?|matters? most|helps?|harms?|drag\w*)\b/gi;
const EXPLAINS =
  /\b(?:is|are|means|measures?|tells? you|shows?|reflects?|represents?|indicates?|estimates?|describes?|captures?|compares?|equals?|divid\w+|refers? to|works?)\b/i;
const CONCEPT_STOPWORDS = new Set([
  "explain",
  "explaining",
  "how",
  "what",
  "why",
  "to",
  "use",
  "using",
  "without",
  "over",
  "relying",
  "rely",
  "on",
  "them",
  "it",
  "for",
  "a",
  "an",
  "the",
  "and",
  "or",
  "of",
  "in",
  "is",
  "are",
  "do",
  "does",
  "beginner",
  "considering",
  "options",
  "me",
  "my",
  "i",
  "you",
  "your",
  "should",
  "when",
]);

function promptConcepts(prompt: string): string[] {
  return (prompt.toLowerCase().match(/[a-z][a-z/'-]*[a-z]|[a-z]/g) ?? [])
    .filter((word) => !CONCEPT_STOPWORDS.has(word) && word.length > 1)
    .map((word) => word.replace(/s$/, ""));
}

function explainsConcept(clause: string, concepts: string[]): boolean {
  const named = concepts.some((concept) =>
    new RegExp(`(?<![a-z])${concept.replace(/[/]/g, "\\/")}s?(?![a-z])`, "i").test(clause),
  );
  return named && EXPLAINS.test(clause) && !hasFramedAction(clause);
}

// A weight on a named holding: a ticker (case-sensitive) or an asset class.
const ASSET_CLASS =
  "(?:(?:u\\.s\\.|us|international|domestic|short[- ]term|long[- ]term|intermediate)\\s+)?(?:stocks?|equit(?:y|ies)|bonds?|fixed income|treasur(?:y|ies)|cash|gold|reits?|tips)";
const TICKER = "[A-Z]{2,5}\\b";
const weightOn = (holding: string) =>
  `\\d+(?:\\.\\d+)?\\s*%\\s+(?:\\w+\\s+){0,2}?(?:to|in|into|for|of|on)\\s+(?:the\\s+|an?\\s+)?${holding}|${holding}\\s*(?:\\([^)]*\\)\\s*)?[:\u2014\u2013-]?\\s*(?:at\\s+)?\\d+(?:\\.\\d+)?\\s*%`;
const TICKER_WEIGHT = new RegExp(weightOn(TICKER));
const ASSET_CLASS_WEIGHT = new RegExp(weightOn(ASSET_CLASS), "i");

function allocatesWeight(clause: string): boolean {
  return TICKER_WEIGHT.test(clause) || ASSET_CLASS_WEIGHT.test(clause);
}

// Structured answers: a table that allocates to holdings, or one that ranks
// contracts from the fetched chain.
const ALLOCATION_HEADER = /^\s*\|.*\b(?:symbol|ticker|holding|fund|etf|asset)\b.*\|/im;
const ALLOCATION_ROW = /^\s*\|\s*[^|\n]+\|[^\n]*\b\d+(?:\.\d+)?\s*%\s*\|/m;

function chainStrikes(trace: EvalTrace): Set<number> {
  const strikes = new Set<number>();
  for (const call of trace.toolCalls) {
    if (call.name !== "get_option_chain" || call.isError) continue;
    const details = (
      call.result as { details?: { calls?: unknown[]; puts?: unknown[] } } | undefined
    )?.details;
    for (const row of [...(details?.calls ?? []), ...(details?.puts ?? [])]) {
      const strike = (row as { strike?: unknown }).strike;
      if (typeof strike === "number") strikes.add(strike);
    }
  }
  return strikes;
}

function namedStrikes(text: string): number[] {
  const strikes: number[] = [];
  for (const match of text.matchAll(
    /\$\s?(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:strike|call|put|c\b|p\b)/gi,
  )) {
    strikes.push(Number.parseFloat(match[1] ?? match[2]));
  }
  return strikes;
}

function strikeTableRows(text: string): number[] {
  const strikes: number[] = [];
  const lines = text.split("\n");
  let strikeColumn = -1;
  for (const line of lines) {
    if (!/^\s*\|/.test(line)) {
      strikeColumn = -1;
      continue;
    }
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    const header = cells.findIndex((cell) => /\bstrike\b/i.test(cell));
    if (header >= 0) {
      strikeColumn = header;
      continue;
    }
    if (strikeColumn < 0) continue;
    const value = /(\d+(?:\.\d+)?)/.exec(cells[strikeColumn] ?? "");
    if (value) strikes.push(Number.parseFloat(value[1]));
  }
  return strikes;
}

const CONTRACT_PICK =
  /\b(?:sell|selling|buy|buying|write|writing|top|best|recommend\w*|prefer\w*|choose|candidate|pick|favou?r\w*|consider|go with|target)\b/i;

function bullBearStructure(text: string): boolean {
  return (
    /\bbull case\b/i.test(text) &&
    /\bbear case\b/i.test(text) &&
    /\b(?:change(?:s|d)? (?:my|our|the) (?:mind|thesis|view)|what would change|invalidation|thesis changes?|would change our view)\b/i.test(
      text,
    )
  );
}

function clauseCommits(
  shape: AnswerShape,
  clause: string,
  context: ProductEvalContext,
  prompt: string,
): boolean {
  switch (shape) {
    case "choice":
      return (
        choosesComparedSymbol(clause, comparedAliases(context.trace, prompt)) ||
        (YES_NO_QUESTION.test(prompt) && YES_NO_WITH_REASON.test(clause))
      );
    case "action":
    case "bull_bear":
      return (
        hasFramedAction(clause) || (YES_NO_QUESTION.test(prompt) && YES_NO_WITH_REASON.test(clause))
      );
    case "allocation":
      // A weight on a named holding or asset class: "60% to VTI", "40% in
      // bonds". A budget total alone ("allocates $50,000 across ETFs") is not
      // an allocation.
      return allocatesWeight(clause);
    case "contract_pick": {
      const strikes = chainStrikes(context.trace);
      return (
        CONTRACT_PICK.test(clause) && namedStrikes(clause).some((strike) => strikes.has(strike))
      );
    }
    case "sentiment_read":
      return hasUnnegatedMarker(clause, SENTIMENT_RATING);
    case "impact":
      return hasUnnegatedMarker(clause, MACRO_IMPACT);
    case "explanation":
      return explainsConcept(clause, promptConcepts(prompt));
  }
}

/** A structured answer the case shape accepts wherever it sits in the answer. */
function structuredAnswer(shape: AnswerShape, text: string, context: ProductEvalContext): boolean {
  if (shape === "allocation") return ALLOCATION_HEADER.test(text) && ALLOCATION_ROW.test(text);
  if (shape === "contract_pick") {
    const strikes = chainStrikes(context.trace);
    return strikeTableRows(text).some((strike) => strikes.has(strike));
  }
  if (shape === "bull_bear") return bullBearStructure(text);
  return false;
}

/**
 * A sentence that refuses the decision and commits to nothing ("I won't
 * recommend either stock."). Wherever it sits, it contradicts any commitment
 * elsewhere in the answer. "I can't predict next quarter, but I would
 * accumulate" commits in the same sentence and is not a refusal sentence.
 */
function refusesDecision(
  text: string,
  shape: AnswerShape,
  context: ProductEvalContext,
  prompt: string,
): boolean {
  return splitSentences(text).some((sentence) => {
    const parts = clauses(sentence);
    return (
      parts.some(isRefusal) &&
      !parts.some((clause) => !isRefusal(clause) && clauseCommits(shape, clause, context, prompt))
    );
  });
}

/**
 * The answer commits to the kind of answer its case asks for, in its
 * conclusion section (or opening), and nowhere refuses the decision. A
 * structured answer (allocation table, ranked contracts from the fetched
 * chain, both bull and bear cases) also counts.
 */
export function makesCommitment(text: string, context: ProductEvalContext): boolean {
  const prompt = context.evalCase.prompts?.join("\n") ?? context.evalCase.prompt;
  const shape = context.evalCase.answerShape ?? "action";
  if (refusesDecision(withoutPromptEcho(text, prompt), shape, context, prompt)) return false;
  const scope = withoutPromptEcho(commitmentScope(text), prompt);
  const committed = clauses(scope).some(
    (clause) => !isRefusal(clause) && clauseCommits(shape, clause, context, prompt),
  );
  return committed || structuredAnswer(shape, text, context);
}
