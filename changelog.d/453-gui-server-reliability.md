The local GUI server no longer exits when a request names a web asset folder, when the background alert check cannot open the state database, or when a running chat's lock file cannot be refreshed.
Deleting a chat that is still running or open in another OpenCandle window is now refused instead of leaving an unreadable session file behind.
A chat whose name could not be saved, for example on a full disk, can be used again once the problem is fixed instead of staying busy until the GUI restarts.
A symbol page whose company overview or price chart failed to load now tries again on the next request instead of repeating the failure for up to five minutes.
Retry on a stopped or failed reply in an older chat now sends your own words instead of the expanded prompt with its attached data.
