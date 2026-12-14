import assert from "node:assert/strict";
import test from "node:test";

import { cryptoRequest, timeRequest, weatherRequest } from "../intent.js";

/* weather ---------------------------------------------------------------- */
test("weather: a single word inside a title is not a weather request", () => {
  assert.equal(weatherRequest("purple rain"), null);
  assert.equal(weatherRequest("temp job"), null);
  assert.equal(weatherRequest("wind"), null);
  assert.equal(weatherRequest("sunny"), null);
  assert.equal(weatherRequest("rain man"), null);
  assert.equal(weatherRequest("singing in the rain"), null);
  assert.equal(weatherRequest("body temperature"), null);
  assert.equal(weatherRequest("economic forecast"), null);
});

test("weather: clear weather queries still answer", () => {
  assert.deepEqual(weatherRequest("weather in london"), { place: "london" });
  assert.deepEqual(weatherRequest("london weather"), { place: "london" });
  assert.deepEqual(weatherRequest("weather"), { place: "" });
  assert.deepEqual(weatherRequest("temperature in new york"), { place: "new york" });
  assert.deepEqual(weatherRequest("temp in london"), { place: "london" });
  assert.deepEqual(weatherRequest("is it going to rain in paris"), { place: "paris" });
  assert.deepEqual(weatherRequest("will it be hot in new york"), { place: "new york" });
  assert.deepEqual(weatherRequest("what is the weather like"), { place: "" });
});

test("weather: a condition word with time or question form answers for here", () => {
  assert.deepEqual(weatherRequest("will it rain tomorrow"), { place: "" });
  assert.deepEqual(weatherRequest("is it raining"), { place: "" });
  assert.deepEqual(weatherRequest("how hot is it"), { place: "" });
});

/* time ------------------------------------------------------------------- */
test("time: a word inside a title is not a time request", () => {
  assert.equal(timeRequest("the time machine"), null);
  assert.equal(timeRequest("time magazine"), null);
  assert.equal(timeRequest("time zone"), null);
  assert.equal(timeRequest("once upon a time"), null);
  assert.equal(timeRequest("daylight saving time"), null);
});

test("time: clear time queries still answer", () => {
  assert.deepEqual(timeRequest("what time is it in tokyo"), { place: "tokyo" });
  assert.deepEqual(timeRequest("time in tokyo"), { place: "tokyo" });
  assert.deepEqual(timeRequest("current time in new york"), { place: "new york" });
  assert.deepEqual(timeRequest("what time is it"), { place: "" });
  assert.deepEqual(timeRequest("current time"), { place: "" });
  assert.deepEqual(timeRequest("the time"), { place: "" });
});

/* crypto ----------------------------------------------------------------- */
test("crypto: an ordinary word is not a coin request", () => {
  assert.equal(cryptoRequest("near"), null);
  assert.equal(cryptoRequest("link"), null);
  assert.equal(cryptoRequest("dot"), null);
  assert.equal(cryptoRequest("op"), null);
  assert.equal(cryptoRequest("ada"), null);
});

test("crypto: clear price queries still answer", () => {
  assert.deepEqual(cryptoRequest("bitcoin"), { coin: "bitcoin", vs: "USD" });
  assert.deepEqual(cryptoRequest("bitcoin price"), { coin: "bitcoin", vs: "USD" });
  assert.deepEqual(cryptoRequest("btc to eur"), { coin: "bitcoin", vs: "EUR" });
  assert.deepEqual(cryptoRequest("price of ethereum"), { coin: "ethereum", vs: "USD" });
  assert.deepEqual(cryptoRequest("ethereum price in gbp"), { coin: "ethereum", vs: "GBP" });
});
