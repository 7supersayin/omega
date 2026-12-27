---
"@omega/agent-harness": patch
"@omega/agent-server": patch
"@omega/cli": patch
"@omega/core": patch
"@omega/gateway": patch
---

Fixed: Omega takes a folder away from other users only when it has just made that folder, or when it is a `.omega` of yours or lies in one. Before, saving a key, an answer about a folder, a chat or a run record also closed a folder that was there already and that you had named for it, for example with `OMEGA_HOME`, `OMEGA_CHAT_STATE_DIR` or `--run-store`: a shared project, a mounted volume or `/home`. Such a folder now keeps its rights. What Omega saves in it is private as before. When other users can read the folder in `OMEGA_HOME`, saving a key there says so in one line on stderr, with what you can do. When they can write in it too, the line comes at every start. Omega does not start when one of its own files in the home, such as `config.json`, a skill or a profile, belongs to another user of the computer, and says how to go on: make the files yours, delete them, or set `OMEGA_TRUST_HOME=1`. When only your saved rules or the kept permission levels belong to another user, as after a move to a new computer, it starts without them, and one line on stderr has the command that makes them yours. It does start with files of root, which `sudo omega` leaves there, in a container, and on a drive that gives every file one owner. When it cannot read some of them, one line on stderr names them and the command that gives them back. On a drive that gives every file one owner or the same rights, one line says once for each home that others can read and change what Omega saves there, and `omega doctor` always says it.

Upgrade: a folder that an earlier release closed stays closed. If other users need it, open it again, for example with `chmod 755 <folder>`. When Omega does not start because of files of another user in its home, look at the files that it names. The message has the command that makes them yours and, behind it, the one that deletes them. If you know them and they are to stay as they are, start with `OMEGA_TRUST_HOME=1`.
