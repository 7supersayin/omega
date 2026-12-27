---
"@omega/cli": patch
---

Fixed: on Windows, the virus scanner has far fewer files to look at when Omega starts after a restart of the computer, or after the scanner got new definitions. The parts of a start now lie in one more file, so the download is larger in this version, on every system.
