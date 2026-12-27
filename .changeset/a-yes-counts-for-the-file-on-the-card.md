---
"@omega/cli": patch
---

Fixed: a yes to a change of a file no longer writes over what you, or Omega in another window, saved in that file while the card stood. Omega looks at the file once more after the yes. When the change would do something else now than the card said, nothing is written and the question comes again with the file as it is: "The file was changed while this question waited." The new card is marked on "No" and covers this one time, in the full screen and in the line chat. After a no, Omega reads the file before it changes it.

Upgrade: a program that answers the questions of a chat keeps its one answer, and the file is written as before. A line on stderr names the file then.
