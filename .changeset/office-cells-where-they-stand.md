---
"@omega/memory": patch
---

Fixed: `omega memory ingest` keeps each value of an Excel sheet under its own column, also behind an empty cell that has a border or a colour. Before, the one value right behind such a cell was kept under the column of the empty cell.

It also keeps the names of the sheets in workbooks written by openpyxl, and reads a table in a Word document as a table when an empty line stands in front of it.

Upgrade: if you have read in a workbook with such empty cells in front of filled ones, read it in again under the same name and with the same options; that replaces the wrong rows. With other options they stay beside the right ones. If the file has a new name, add `--id mm:` with the old one, for example `--id mm:prices.xlsx`. If the file is gone, `omega memory list` shows the rows with their ids, and `omega memory delete <id>` removes one.
