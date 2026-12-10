While a provider rate-limits a request, the terminal tool row and the GUI progress line now say so, for example "CoinGecko rate limit: retrying in 30s", instead of looking frozen.
One run now spends at most two minutes in total waiting to retry rate-limited requests, and once a provider stays rate limited it is skipped for its Retry-After instead of every later call paying the full retry; a call cut short this way says it was rate limited.
An optional free CoinGecko demo key, COINGECKO_DEMO_API_KEY, raises the crypto rate limit to 100 calls a minute; without it CoinGecko works as before.
