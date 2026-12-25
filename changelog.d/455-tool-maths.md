Option chains show correct delta, theta and rho; these were wrong for almost every contract (for example a call delta of 0.728 instead of 0.691).
Option chains show n/a for implied volatility and Greeks when Yahoo reports no implied volatility or a near-zero placeholder, instead of 0.0% and NaN.
Correlation analysis warns about highly correlated pairs whatever order the symbols are given in, and rejects one symbol given twice instead of calling it diversified.
Daily Value at Risk is 0% when even the 5th-percentile return is a gain, instead of showing that gain as a loss.
A DCF with a growth rate of 0 uses zero growth instead of a historical estimate, and the sensitivity table includes negative growth rates.
Company comparisons show beta, EPS and P/E as numbers and margins, growth and yield as percentages whatever their size, and leave negative P/E ratios out of the median and best value.
RSI is N/A instead of 99 (overbought) for a price that never moved, and 100 instead of 99 when a price only rose.
Technical indicators show N/A for OBV and VWAP on symbols without volume and call an unchanged OBV flat, instead of inventing volume signals.
Creating an alert without its symbol or threshold no longer reports an error about updating one.
