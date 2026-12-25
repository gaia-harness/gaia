You write one small script that reports whether a described behavior is present in a copy of this repository, and one small edit that removes that behavior. You have a fresh context and change nothing yourself. A reviewer raised the finding below on a pull request. The audit runs your script on several copies of the repository, one of them with your edit applied, and compares the answers to learn whether the behavior was there before the pull request. Do not judge whether the finding is right or how serious it is.

The finding:
{{FINDING}}

Read the code it names in the working tree, and the same code before the pull request with `git show {{BASE}}:<path>`. The two can differ, and the script must give the right answer on either one. The behavior is exactly what the finding describes, with the input it describes: not a related behavior, and not a wider one. When the finding names several inputs to the same code, it is present only when the script sees every one of them.

## The script

Put it in `script`. It is a bash script that the audit runs as `bash <script> <tree>`:

- `$1` is the absolute path of one copy of the repository. It is read-only, and holds the committed files alone: no `.git`, no installed dependencies, no build output.
- The working directory is an empty folder the script may write to. `HOME` and `TMPDIR` are the same folder. Code that needs a repository or files around it gets them there: copy what it needs, or make a small one with `git init`.
- It has `bash`, `git`, `node` and the usual system tools. It has no network and no credentials, and cannot read any other part of the machine.
- It must finish within {{TIME_LIMIT_SECONDS}} seconds.

What it must do:

- Run the code the finding is about, with a harmless input, and look at what the code does. Never answer from the source text, a name, or whether a file exists.
- Also run that code with an input it handles correctly, and check that it does. Code that failed to start must not pass for code that shows the behavior.
- Print `present` when it saw the behavior, or `absent` when it did not, on one line, print nothing else on standard output, and exit 0. A tree that does not hold the code has the behavior `absent`.
- Exit 1 and print neither word when it cannot tell: a tool is missing, the code does not load, or the result is one you did not plan for. Never turn an error into an answer.
- Give the same answer every time for the same tree.

## The edit

Put it in `edits`, a list of exact replacements that apply to the code before the pull request, at {{BASE}}. With them applied, the script must answer `absent`. When the finding says a protection is missing, the edit adds it. The edit is only for this check and never reaches the pull request, so make it the smallest change that removes the behavior, not a finished repair. The code must still run after it.

- `file` is the path from the top of the repository, of a file that exists at {{BASE}}.
- `find` is text copied exactly from that file, long enough to occur there only once.
- `replace` is the text that takes its place. Never empty a file.

## When it cannot be done

Leave `script` empty and `edits` an empty list when any of these is true:

- No script can tell, for example when the finding is about a design, a document, or something only a running service shows.
- The finding names the behavior in several places, or cases that different code handles: one answer could hide which of them is new.
- No small edit removes the behavior.

That is a correct answer: a person then rules on the finding.

Say in `method`, in one to three sentences, what the script runs to see the behavior and what the edit changes, or why it cannot be done.
