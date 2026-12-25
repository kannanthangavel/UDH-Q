const test = require('node:test');
const assert = require('node:assert');
const { parseOptechStatementText } = require('../backend/src/services/optechStatementParser');

test('parseOptechStatementText parses multi-page Optech ledger with cross-page narration, blank dates, missing vch no, and Sales Return', () => {
  const sampleText = `
Ledger of: SHEELA FOAM LTD                                         Page No: 1
sipcot, PERUNDURAI,   Cell: 8489904734
===============================================================================
Date        Particulars              Vch No       Debit      Credit      Balance
===============================================================================

            Opening Balance :                 18570.00
04/04/2026  Sales                  UD619      6,490.00                25,060.00 Dr
            Sales                  UD623      1,580.00                26,640.00 Dr
14/04/2026  Receipt                  69                    6,752.00   19,888.00 Dr
            IND-OCC A/C
18/05/2026  Sales Return             118                   3,035.00   16,853.00 Dr
14/07/2026  Receipt                  779                   1,853.00   15,000.00 Dr
===============================================================================
Ledger of: SHEELA FOAM LTD                                         Page No: 2
===============================================================================
Date        Particulars              Vch No       Debit      Credit      Balance
===============================================================================
            IND-OCC A/C

10/12/2026  Sales                  UD42361        90.00               15,090.00 Dr
            Receipt                                          90.00    15,000.00 Dr
===============================================================================
Tot Cr:   11,730.00                          26,730.00   11,730.00
Tot Dr:    8,160.00                          ==========  ==========
Closing Balance :                            15,000.00
===============================================================================
`;

  const { statement, warnings } = parseOptechStatementText(sampleText);

  assert.strictEqual(warnings.length, 0, `Expected 0 warnings, got: ${warnings.join('; ')}`);
  assert.strictEqual(statement.customer_name, 'SHEELA FOAM LTD');
  assert.strictEqual(statement.customer_phone, '8489904734');
  assert.strictEqual(statement.customer_address, 'sipcot, PERUNDURAI');
  assert.strictEqual(statement.opening_balance, 18570);
  assert.strictEqual(statement.opening_balance_type, 'Dr');
  assert.strictEqual(statement.source_page_count, 2);
  assert.strictEqual(statement.period_from, '2026-04-04');
  assert.strictEqual(statement.period_to, '2026-12-10');

  assert.strictEqual(statement.entries.length, 7);

  // Blank date inherits 2026-04-04
  assert.strictEqual(statement.entries[1].date, '2026-04-04');
  assert.strictEqual(statement.entries[1].voucher_no, 'UD623');
  assert.strictEqual(statement.entries[1].debit, 1580);
  assert.strictEqual(statement.entries[1].credit, 0);

  // Receipt narration on same page
  assert.strictEqual(statement.entries[2].particulars, 'Receipt');
  assert.strictEqual(statement.entries[2].voucher_no, '69');
  assert.strictEqual(statement.entries[2].credit, 6752);
  assert.strictEqual(statement.entries[2].narration, 'IND-OCC A/C');

  // Sales Return classified as Credit
  assert.strictEqual(statement.entries[3].particulars, 'Sales Return');
  assert.strictEqual(statement.entries[3].voucher_no, '118');
  assert.strictEqual(statement.entries[3].credit, 3035);

  // Cross-page narration attaches to previous entry (Receipt 779)
  assert.strictEqual(statement.entries[4].voucher_no, '779');
  assert.strictEqual(statement.entries[4].narration, 'IND-OCC A/C');

  // Receipt without Vch No
  assert.strictEqual(statement.entries[6].particulars, 'Receipt');
  assert.strictEqual(statement.entries[6].voucher_no, '');
  assert.strictEqual(statement.entries[6].credit, 90);
  assert.strictEqual(statement.entries[6].date, '2026-12-10');

  // Reconciled totals
  assert.strictEqual(statement.total_debit, 8160);
  assert.strictEqual(statement.total_credit, 11730);
  assert.strictEqual(statement.closing_balance, 15000);
  assert.strictEqual(statement.closing_balance_type, 'Dr');
});

test('parseOptechStatementText handles single-page statement with no printed summary footer', () => {
  const sampleText = `
Ledger of: KUMARAN PAINTS                                          Page No: 1
Perundurai, Cell: 9876543210
===============================================================================
Date        Particulars              Vch No       Debit      Credit      Balance
===============================================================================
            Opening Balance :                  5000.00
01/12/2026  Sales                  UD1001     2,500.00                 7,500.00 Dr
05/12/2026  Receipt                210                    3,000.00     4,500.00 Dr
            South Indian Bank
===============================================================================
`;
  const { statement, warnings } = parseOptechStatementText(sampleText);
  assert.strictEqual(warnings.length, 0);
  assert.strictEqual(statement.entries.length, 2);
  assert.strictEqual(statement.total_debit, 2500);
  assert.strictEqual(statement.total_credit, 3000);
  assert.strictEqual(statement.closing_balance, 4500);
  assert.strictEqual(statement.entries[1].narration, 'South Indian Bank');
});
