When the model chosen for a chat or saved as the default no longer exists, the GUI, the terminal and `opencandle doctor` now name it and the model used instead, and OpenCandle stays with the same provider when it can.
The model chosen in Settings is now the default for new chats, while the picker in the composer still changes one chat only.
Saving a key for a second model provider no longer moves new chats to that provider.
A data provider set to "Never ask" now has an "Ask again" button in Settings.
A symbol page without a price now says whether the symbol is unknown or delisted, the data provider is not answering, or its latest price is out of date.
Result cards no longer run off the edge of a phone screen.
The DCF card now names its assumptions and shows the rates as percents.
A bullet that contains "|" is no longer drawn as a table.
The GUI and Settings > Diagnostics now name an add-on that failed to load.
`opencandle install` now reports a missing path in one line instead of a stack trace.
Stopping `opencandle gui` or `opencandle monitor` with a signal now also stops the process it started.
