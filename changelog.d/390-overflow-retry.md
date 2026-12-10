When a long chat silently overflows the model's context, OpenCandle now asks again once after Pi compacts the chat, instead of stopping with an empty reply.
In the terminal, when that retry comes back empty too, OpenCandle now says the reply was empty after a context overflow and how to retry, instead of showing nothing.
