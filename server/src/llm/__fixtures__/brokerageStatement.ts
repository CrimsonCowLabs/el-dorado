// A fixture brokerage statement (#59), as a user would paste it into the Accounts page's AI panel
// (or screenshot it), and the propose_statement_import arguments a model reads from it. Whether the
// model read it from text or from a screenshot through the Vision Model, the tool gets the same call.

export const STATEMENT_TEXT = `ACME BROKERAGE  -  Roth IRA  ****1234
Statement period: 03/01/2026 - 03/31/2026

HOLDINGS                     Quantity   Avg cost    Cost basis   Market value
Apple Inc (AAPL)                   10    $150.00     $1,500.00      $2,100.00
Vanguard Total Stock (VTI)       25.5    $200.00     $5,100.00      $6,630.00
MSFT Jun 19 2026 400 Call           2      $5.25     $1,050.00        $900.00
SPY Apr 17 2026 500 Put (short)    -1      $3.10      -$310.00       -$120.00

Cash & sweep                                                        $12,345.67
Total account value                                                 $21,855.67`;

export const STATEMENT_IMPORT_ARGS = {
  statement_date: "2026-03-31",
  holdings: [
    { symbol: "AAPL", quantity: 10, average_cost: 150 },
    { symbol: "VTI", quantity: 25.5, average_cost: 200 },
    { symbol: "MSFT", quantity: 2, average_cost: 5.25, instrument_type: "OPTION", option_type: "CALL", strike: 400, expiration: "2026-06-19" },
    { symbol: "SPY", quantity: -1, average_cost: 3.1, instrument_type: "OPTION", option_type: "PUT", strike: 500, expiration: "2026-04-17" },
  ],
  cash: 12345.67,
};
