The audit fixes a Minor unless you show that both of these hold; then it only lists it:
1. No user would notice it. A user is anyone who uses what the pull request delivers, in the way they use it: the person on the page, assistive technology included; the code that calls a library's public API; the person or script that runs a command and reads its output or exit code; the session that follows an instruction (a skill, a rule, a prompt, a hook's message), and the person it works for. Someone who only reads, edits or tests the source, or reads a server log, is not a user, unless that is what the pull request delivers.
2. It breaks no stated requirement. A requirement that asks for a test is broken when no test really proves the case it names. A project convention or rule file is not a stated requirement.
Settle the severity first, and never lower one so that a finding is only listed. To show that both hold, give the Minor two more fields, each one short sentence:
- "unnoticed_because": who the users of the changed thing are, and why none of them would notice, now or in a case they can reach.
- "nearest_requirement": the stated requirement that comes nearest and why the finding does not break it, or "none" when no requirement comes near or none is stated.
Leave both fields out, so that the Minor is fixed, whenever you are unsure of either answer. A Minor listed by mistake costs more than a needless fix.
These are always fixed, so never give them the two fields, however few people meet them:
- a security finding, or one you are unsure about.
- an accessibility defect.
- input or data that is lost, changed or saved wrong.
- a false statement that misleads its reader, wherever it stands: a page, a message, an instruction, or a code comment, although a comment's reader is not a user. A comment that is true and only restates the code is not one.
- a check, guard or gate that reports clean when it did not run. A test that ran and proves less than its name says is not one.
- an earlier finding you report again, or a repair that does not do what its finding asked.
A missing test for behavior that works today, a security behavior included, meets the first condition; only a requirement that asks for that test makes it one to fix.
