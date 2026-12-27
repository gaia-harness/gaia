How to repair a false or inexact sentence in Markdown or a code comment, and a needless comment (one that only restates the code). Take the first row that fits:
- A requirement you were given asks for the sentence: keep it and make it true, even when the finding says to delete it.
- A README, a changelog entry, or help or error text a script prints: correct it.
- It stops a reader from leaking, deleting or bypassing something: correct it. Never delete it.
- A tool reads the comment (a directive, a pragma, a marker), or `.claude/rules/code-comments.md` keeps it: never delete it; correct it when it is false.
- It is an instruction, a decision or its reason, or something the code cannot show: correct it.
- It only describes or restates what code does: delete it, or on a page replace it with the file or command that shows it.
- You cannot tell: correct it.

Never repair a description by adding an exception to it.
