The gate fails a repair that takes a harness file over 400 lines, tests included, when the pull request made that file or grew it by more than a quarter. When a later message says the gate failed at its `line-limit` step, the log lists each such file under `FAIL  line-limit`. Split each one, for that message only and past your scope budget: create a new file beside it, move whole functions, constants or types there, and leave both at 400 lines or fewer.

- The driver compares the two trees and throws the whole fix away unless the split is a pure move. Each line you take out must stand unchanged in the new file; a declaration may gain `export`. Any other line you add must be an import, a re-export, a source line or a comment. Never rewrite, trim or join a line to make a file fit.
- When `export` in front of a declaration would make the formatter wrap its line, leave the line alone and add `export {<name>};` instead.
- Edit no other file: re-export what moved from the original file, or source the new file there, so no importer changes.
- In a test file, move helpers and fixture data, never a test.
- Name the new file so that it is not on the list of files you may not edit, and in the maintainer's protected paths neither. When no such name exists, change nothing.
- Add the new file to `changed_paths`, at the top level and in the entry whose repair grew the file.
