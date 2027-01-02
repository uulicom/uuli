# The price catalog, version 1

The public format for the API prices behind Usage's cost estimates. The app's own prices use it, and so must any tool that proposes new ones.

- `price-catalog.v1.schema.json`: the JSON Schema, made from `catalogSchema` in `apps/core/src/lib/server/ai/prices.ts`. After changing that, run `node apps/core/scripts/price-schema.ts`, then prettier on the result. A test fails when the two differ.
- `price-catalog.v1.example.json`: an invented catalog with a price change, prompt tiers, a gap in the dates and a price left unknown.

## Prices

- Every rate is US dollars for one million tokens, as a decimal string: `"0.125"`, never `0.125`.
- `input` and `output` must be known. If either is not, leave the model out and its requests show as unknown.
- `cacheRead`, `cacheWrite5m` and `cacheWrite1h` say three different things:
  - a string is the price;
  - `null` means the source was read and lists no such price;
  - left out means nobody has verified it.
- Tokens whose rate is `null` or left out are never priced at zero. The rest of the request is priced and the estimate is marked partial. If the count itself is missing too, `null` means there is nothing to miss, and a rate left out leaves the whole request unpriced.
- `tiers` go from the smallest prompts to the largest. `maxPrompt` is the largest prompt a tier covers, so a price that starts at 200,000 tokens puts 199,999 on the tier before it.
- When a provider has one price for a cache write, however long it is kept, `cacheWrite5m` and `cacheWrite1h` both hold it.
- The usage ledger does not record how long a cache write was kept or the size of each prompt. Where that changes the price, the estimate is a range.
- Codex counts cache writes inside its input and never says how many there were. When both write rates are known, the estimate runs from no writes to all of the uncached input being written. When one is left out, the request stays unpriced.
- Rates are the standard ones. The ledger does not record Fast mode, batch or regional prices.

## Dates

- Days are in UTC. `from` is the first day a price holds and `until` is the first day it does not.
- `announced`: the source states the day the price starts. `from` is that day.
- `observed`: the source does not say when the price began. `from` is the first day it was seen there: the day it was read, or the date of the provider's own post that lists it. Never move it earlier.
- A model's launch post often leaves out the 1-hour cache write. Anthropic's caching page sets it at twice the input price, so an entry that uses that rule lists the page as a source too.
- OpenAI's launch posts give the short-prompt prices. Its Fast mode page lists short and long prices at twice the standard ones, with long prompts starting above 272,000 tokens. The standard long prices in the catalog are half of that page's. OpenAI's July 30, 2026 post states the "twice" for GPT-5.6 Sol. For the other models it rests on their short prices, which are all exactly half of that page's. Cache writes cost 1.25 times the uncached input from GPT-5.6 on, as its preview post says.
- The first source is the page the Cost tab links to, so it must show the entry's own prices. When no page lists them, put the page they are worked out from first and say how in `note`, which the Cost tab shows. GPT-5.6 Sol from January 1, 2027 is half of the Fast mode page. GPT-6.2 Sol's post only says it keeps GPT-6.1 Sol's prices, so GPT-6.1 Sol's post comes first. Never use `note` for a guess. A provider can edit an old post after a price change. Sonnet 5.5's launch post now gives its $0.10 cache read, so the entry for its first days puts Haiku 5.5's post first: that one says the price was $0.20 until October 7, 2026.
- When an observed price changes, end the old entry the day after it was last read and start the new one the day it was first read. Days between stay unpriced.
- Keep old entries. Past requests keep the price of their own day.

## What the JSON Schema cannot check

`parseCatalog` also refuses a whole catalog when:

- two entries price one model of one provider on the same day;
- an entry ends on or before the day it starts;
- tiers are out of order, or any but the last has no top;
- an observed price starts after the last day it was read;
- a source was read after the day the catalog was published;
- a source is not `https`.

## Versions

Unknown fields are refused, so any change to the shape needs a new `schema` number and a new file address. Within a schema, `version` goes up with every edit. A reader must never replace a catalog with one of a lower `version`.

To override prices, parse another catalog and pass it before the app's own to `costReport(span, now, catalogs)`. It covers only its own models and days.

## The signed file

A published catalog is one static file:

```json
{
  "schema": 1,
  "key": "<key id>",
  "signature": "<base64>",
  "catalog": "<the catalog's JSON, as text>"
}
```

The signature is Ed25519 over the exact UTF-8 bytes of the `catalog` text. Use the signing key for nothing else. `openSigned` in `apps/core/src/lib/server/ai/price-file.ts` checks it.

## Live updates

`apps/core/src/lib/server/ai/price-updates.ts` downloads the signed file for users who turn on "Keep API prices up to date" (`docs/decisions/2027-01-01_price-updates-with-a-yes.md`). `PRICE_FEED` in that file is null, so no copy can ask for anything yet.

A published catalog replaces the app's own one. It does not add to it, so it must hold every entry, old ones included. Its `version` continues from the highest one in `apps/core/src/lib/server/ai/price-catalog.ts`. The app uses it only while its version is the higher of the two.

Before setting `PRICE_FEED`, a person checks all of these on the real host and keeps the evidence:

- One fixed `https` address that answers 200 with the signed file, at most 1 MB, and never redirects.
- No cookies, including ones inherited from the domain or added by bot protection.
- No network error reporting: no `NEL`, `Report-To` or `Reporting-Endpoints` header.
- Request logs and tracing turned off explicitly, with a test on that configuration.
- The signing key is used for nothing else, and its public half is in `PRICE_FEED`.
- A person reviews every price change before it is signed.
