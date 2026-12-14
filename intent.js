/* Pure answer-card intent matchers for Yoph Search.
 *
 * A search should only become an answer card when the query clearly asks for
 * one. Matching a single word anywhere in the query is not enough: "purple
 * rain" is a song, "temp job" is work, "the time machine" is a book, and
 * "near" or "link" are ordinary words before they are coin tickers.
 *
 * These functions have no DOM or network dependencies so the page and the
 * Node tests can share them.
 */

/* weather ---------------------------------------------------------------- */
/* Strong nouns almost always mean weather. A condition word ("rain", "wind",
   "sunny") is only weather when the query also gives it a place, a time or a
   question form; otherwise it is a song, a film or an ordinary topic. */
const WEATHER_STRONG = /\b(weather|humidity|precipitation)\b/i;
const WEATHER_CONDITION = /\b(forecast|temperature|temperatures|temp|temps|rain|raining|rains|rainy|snow|snowing|snows|snowy|sunny|sunshine|wind|windy|cloudy|overcast|storm|stormy|thunder|thunderstorm|fog|foggy|hail|sleet|drizzle|shower|showers|hot|cold|warm|chilly|freezing|humid|degrees)\b/i;
const WEATHER_TIME = /\b(today|tomorrow|tonight|this week|this weekend|this morning|this afternoon|this evening|right now|currently|now|outside)\b/i;
const WEATHER_QUESTION = /\b(?:will|is|are|does|do)\s+(?:it|there|we|i)\b|\b(?:going to|gonna)\b|^how\s+(?:hot|cold|warm|windy|sunny|rainy|snowy|humid)\b/i;
/* Words that are the subject of the weather query, not part of a place name.
   Adjectives such as "sunny" or "rainy" are left in place because they appear
   in real place names (Sunny Isles Beach, Rainy Lake). */
const WEATHER_STRIP = /\b(weather|forecast|temperature|temperatures|temp|temps|humidity|precipitation|rain|raining|rains|snow|snowing|snows|drizzle|shower|showers)\b/gi;
const WEATHER_TIME_STRIP = /\b(today|tomorrow|tonight|this week|this weekend|this morning|this afternoon|this evening|right now|currently|now|please|outside)\b/gi;
const NOT_A_PLACE = /^(?:here|there|it|this|that|these|those|my|your|his|her|our|their|rain|raining|sun|sunshine|wind|snow|weather|forecast|temperature|morning|afternoon|evening|night|tonight|weekend|week|world|end|beginning|meantime|future|past|today|tomorrow)$/i;
const SELF_PLACE = /^(?:me|here|there|it|outside|local|locally|home|my (?:location|area|city|town|place|time|country)|the (?:area|city|town|country)|around here)$/i;

/* A bare "<word> in <place>" phrase is a forecast only for a weather noun or a
   sky condition, and only when it leads the query: "rain in london" answers,
   while "sunny in philadelphia" and "the wind in the willows" are titles. */
const WEATHER_FRONT = /^(?:rain|rains|raining|rainy|snow|snows|snowing|snowy|sleet|hail|hailing|storm|storms|stormy|thunder|thunderstorm|showers?|drizzle|drizzling|fog|foggy|wind|windy|cloudy|overcast|humid|humidity|temp|temps|temperature|temperatures|forecast)\b/i;

function weatherPlace(query) {
  const text = String(query || "")
    .replace(WEATHER_STRIP, " ")
    .replace(WEATHER_TIME_STRIP, " ");
  /* When a place preposition is present, the place is what follows it, so an
     adjective before the preposition ("hot in new york") is not kept. */
  const afterPreposition = text.match(/\b(?:in|at|for|near)\s+(.+)$/i);
  const rest = afterPreposition ? afterPreposition[1] : text
    .replace(/^\s*how\s+(?:hot|cold|warm|windy|sunny|rainy|snowy|humid|dry|wet)\b\s*(?:is|are|will|would|does|do)?\s*(?:it|there|we)?\s*/i, " ")
    .replace(/^\s*(?:how(?:'s| is)|what(?:'s| is)?|will it|is it|does it|should i|do i|can i)\s+(?:(?:going to|gonna)\s+)?(?:be\s+)?/i, " ")
    .replace(/\blike\b/gi, " ");
  let cleaned = rest
    .replace(/^\s*(?:(?:in|for|at|of|near)\s+|the\s+)+/i, " ")
    .replace(/[?!.]+$/, "")
    .replace(/\s+/g, " ").trim();
  /* "weather near me" and "is it cold outside" ask for where the person is,
     not for a place called Me or Cold. */
  if (SELF_PLACE.test(cleaned)) cleaned = "";
  else if (!afterPreposition && WEATHER_CONDITION.test(cleaned)) cleaned = "";
  else if (/^(?:in|on|at|for|of|to|near|the|a|an|is|it|be|here|there|and|or)$/i.test(cleaned)) cleaned = "";
  return cleaned.slice(0, 60);
}

function weatherContext(text) {
  if (WEATHER_TIME.test(text)) return true;
  if (WEATHER_QUESTION.test(text)) return true;
  const place = text.match(/\b(?:in|at|for|near)\s+(?:the\s+)?([a-z][\w'.-]*)/i);
  if (place) {
    const word = place[1].toLowerCase();
    if (!WEATHER_CONDITION.test(word) && !NOT_A_PLACE.test(word)) return WEATHER_FRONT.test(text);
  }
  return false;
}

export function weatherRequest(query) {
  const text = String(query || "").trim();
  if (!text) return null;
  if (WEATHER_STRONG.test(text)) return { place: weatherPlace(text) };
  if (WEATHER_CONDITION.test(text) && weatherContext(text)) return { place: weatherPlace(text) };
  return null;
}

/* time ------------------------------------------------------------------- */
/* Only an explicit "time" request answers: "time", "what time is it", or a
   time with a place ("time in tokyo", "what time is it in tokyo"). A query
   where "time" is part of a title ("the time machine", "time magazine") is a
   normal search. */
export function timeRequest(query) {
  const text = String(query || "").trim().replace(/[?!.]+$/, "").trim();
  if (!/\btime\b/i.test(text)) return null;
  const placeMatch = text.match(/^(?:what(?:'s| is)?\s+)?(?:the\s+)?(?:current\s+|local\s+|exact\s+)?time\s+(?:is\s+it\s+)?(?:right\s+now\s+)?(?:in|at)\s+(.+)$/i);
  if (placeMatch) {
    const place = placeMatch[1]
      .replace(/\b(?:right\s+now|now|today|tonight|currently|please|exactly)\b/gi, " ")
      .replace(/\s+/g, " ").trim();
    if (!place) return { place: "" };
    if (!/^[a-z\u00c0-\u024f' .-]+$/i.test(place)) return null;
    return { place: place.slice(0, 60) };
  }
  if (/^(?:what(?:'s| is)?\s+)?(?:the\s+)?(?:current\s+|local\s+|exact\s+)?time(?:\s+(?:is\s+it|now|right\s+now|today|here|locally))?$/i.test(text)) {
    return { place: "" };
  }
  return null;
}

/* crypto ----------------------------------------------------------------- */
const CRYPTO = {
  bitcoin: "bitcoin", btc: "bitcoin", ethereum: "ethereum", eth: "ethereum",
  solana: "solana", sol: "solana", dogecoin: "dogecoin", doge: "dogecoin",
  cardano: "cardano", ada: "cardano", ripple: "ripple", xrp: "ripple",
  litecoin: "litecoin", ltc: "litecoin", polkadot: "polkadot", dot: "polkadot",
  chainlink: "chainlink", link: "chainlink", avalanche: "avalanche-2", avax: "avalanche-2",
  tron: "tron", trx: "tron", shiba: "shiba-inu", shib: "shiba-inu",
  polygon: "matic-network", matic: "matic-network", stellar: "stellar", xlm: "stellar",
  cosmos: "cosmos", atom: "cosmos", near: "near", aptos: "aptos", apt: "aptos",
  arbitrum: "arbitrum", arb: "arbitrum", optimism: "optimism", op: "optimism",
  sui: "sui", toncoin: "the-open-network", ton: "the-open-network",
  uniswap: "uniswap", uni: "uniswap", pepe: "pepe",
};

/* A bare coin name only answers when it is unambiguously a coin. Tickers and
   names that are also common English words ("near", "link", "dot", "op",
   "ada", "sol", "ton") need an explicit price request instead. */
const CRYPTO_BARE = new Set([
  "bitcoin", "btc", "ethereum", "eth", "litecoin", "ltc", "dogecoin", "doge",
  "cardano", "solana", "polkadot", "chainlink", "uniswap", "xrp", "avax", "matic",
]);

const FIAT = new Set([
  "USD", "EUR", "GBP", "JPY", "CNY", "INR", "KRW", "BRL", "MXN", "CAD",
  "AUD", "NZD", "CHF", "SEK", "NOK", "DKK", "PLN", "TRY", "ZAR", "HKD",
  "SGD", "RUB", "ILS", "THB", "AED", "SAR", "PHP", "IDR", "MYR", "CZK",
]);

const CRYPTO_STRIP = /^(?:the\s+)?(?:price of|cost of|value of|how much is|how much are|what is|what's|whats)\s+/i;

export function cryptoRequest(query) {
  let text = String(query || "").trim().replace(/[?!.]+$/, "").replace(/,/g, "")
    .replace(CRYPTO_STRIP, "").replace(CRYPTO_STRIP, "").trim();
  if (!text) return null;
  let match;
  let explicit = false;
  match = text.match(/^([a-z0-9 ]+?)\s+(?:price|worth|value)(?:\s+(?:in|to)\s+([a-z]{3}))?$/i);
  if (match) explicit = true;
  if (!match) {
    match = text.match(/^([a-z0-9]+)\s+(?:to|in)\s+([a-z]{3})$/i);
    if (match) explicit = true;
  }
  /* "btc usd" is a pair even without a joining word. */
  if (!match) {
    match = text.match(/^([a-z0-9]+)\s+([a-z]{3})$/i);
    if (match) explicit = true;
  }
  if (!match) match = text.match(/^([a-z0-9]+)$/i);
  if (!match) return null;
  const key = match[1].trim().toLowerCase();
  const coin = CRYPTO[key];
  if (!coin) return null;
  if (!explicit && !CRYPTO_BARE.has(key)) return null;
  /* "link in bio" and "dot in css" are not pairs: the quote must be money. */
  const quote = match[2] ? String(match[2]).toUpperCase() : "";
  if (quote && !FIAT.has(quote)) return null;
  return { coin, vs: quote || "USD" };
}
