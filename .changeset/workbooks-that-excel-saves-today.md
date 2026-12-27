---
"@omega/core": patch
---

Fixed: the chat reads workbooks saved by Excel 2013 and later. Before, most of them were refused with "file_read: workbook contains duplicate workbook properties". Excel writes a second entry of that name for its newer versions, and Omega counted it as the same one. A workbook with a button, a checkbox or an embedded file on a sheet is read as well; it could be refused with "file_read: malformed worksheet row close tag".
