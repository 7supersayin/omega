---
"@omega/cli": patch
---

Fixed: a picture, a PDF, a sound or a film that you drop into the chat goes along however your terminal writes its name: with plain blanks, as a `file://` address, one name per line, with an apostrophe in quotes, or with the narrow blank that macOS puts into the name of a screenshot. Before, the model got only words in these cases. A text that you paste stays a text, also when you change it in the message box: when it names a picture of this computer, Omega says that the picture did not go along. A file that the text names with `@` goes, as before, and Omega says that too. A large paste is read faster: a log of 2 MB held the window for many seconds, now for less than one. A picture with a wrong ending, such as a JPEG called `.png`, goes along as what it is, and code that you paste beside a picture keeps its blanks.
