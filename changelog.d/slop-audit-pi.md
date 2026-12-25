First-run setup no longer offers a Google browser sign-in that could never work; connect Google with an API key instead.
Signing in with OpenAI in the browser selects a fast default model again instead of opening the full model list.
`/setup` now lets you change the model connection when a model already works, instead of reporting success without doing anything.
One request asks for at most one data-provider key, and a one-time skip of Reddit or X setup is not asked again in the same chat.
Answers to setup prompts that overlap are all saved.
An empty provider key environment variable no longer hides a key saved with `/connect`.
`/connect` shows the signup link, so you can still get a key when no browser opens.
OpenCandle reports an error instead of quietly turning disabled tools back on when it cannot read their settings.
Reddit and X errors now also redact bare `cookie=` values and cookies printed as JSON.
Two OpenCandle processes can no longer both take over the same session after a crash or from another user account.
