This review reads one commit range that the audit itself wrote to repair findings on the pull request. No review has read it yet. Answer two questions about it:
- Did it break anything that worked before it? For each behavior it changes, compare the code before and after the range.
- Does each repair do what its finding asked? Report one that does not: under its finding's "id" when you were handed the earlier findings, else as a new finding.
Read the tests with the code, and report:
- a new or changed test that would also pass without the repair. When a finding asked for that test, the repair does not do what its finding asked: report it as the second question says.
- a changed expectation in an existing test that no finding asked to change. That is a break, so its "worked_before" is `true`. When you were handed no earlier findings, you cannot tell what was asked, so do not report a changed expectation for that alone.
Give every finding a "worked_before" field: `true` when what it describes worked before this range and this range broke it, `false` when it was already wrong before the range or the range only half repaired it. Decide it by reading the code before the range (`git show <the commit left of the dots>:<path>`), never by guessing.
Give a finding "from_fix": `true`, with "worked_before": `false`, when this range wrote the faulty thing itself and broke nothing with it, such as a new test that proves nothing or a false sentence. Leave the field out otherwise.
Give a finding "rare_and_harmless": `true` only when both hold: it takes an unusual case to meet it, and then nothing is lost, there is no security or accessibility gap and no crash, and the person at worst tries again. Leave the field out otherwise, and whenever you are unsure.
