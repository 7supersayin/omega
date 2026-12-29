---
"@omega/core": patch
---

Fixed: a made sheet keeps every amount as it was given, with its digits and its currency, in the page, the CSV file and the Excel file. Excel opens the workbook without a repair: each tab has a name of its own, and characters that a workbook cannot hold are left out. A sheet holds up to 50 tabs, 200 columns and 10,000 rows in each and 500,000 cells in all, and names what is over a limit. A formula that only a spreadsheet program can compute, such as `SUMIF`, stays in the file for that program. A cell whose formula cannot be calculated stays empty, and so does one that needs it; the note under the table names them and the sums without them.

Upgrade: nothing to do. Sheets that you saved open as before.
