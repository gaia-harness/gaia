## 🔴 GAIA Audit: Parked

1 Major problem blocks the merge. The audit fixed 2 problems and could not fix this one.

### Blocking the merge

- 🔴 **Major** · [When the limit on paths cannot be read, every neighbouring file is skipped without a warning.](https://github.com/gaia-harness/gaia/blob/c3c6337b637946304aa6bafb8a0006a7b6ed9ba6/.gaia/cli/src/audit/neighbours.ts#L135)<br>The fix needs more files than the audit may change
  <details><summary>Impact and suggested fix</summary>

  **Impact:** The fix misses files that name the same thing, and nobody is told.

  **Suggested fix:** Report the unreadable limit and keep the neighbours.

  `.gaia/cli/src/audit/neighbours.ts:135`

  </details>

<details><summary>Fixed: 2 findings</summary>

- 🔴 **Major** · [a | pipe and newline.](https://github.com/gaia-harness/gaia/blob/c3c6337b637946304aa6bafb8a0006a7b6ed9ba6/src/fixed.ts#L1)
  <details><summary>Impact and suggested fix</summary>

  **Impact:** not given by the review

  **Suggested fix:** not given by the review

  `src/fixed.ts:1`

  </details>
- 🔴 **Major** · [a | pipe and newline.](https://github.com/gaia-harness/gaia/blob/c3c6337b637946304aa6bafb8a0006a7b6ed9ba6/src/fixed.ts#L2)
  <details><summary>Impact and suggested fix</summary>

  **Impact:** not given by the review

  **Suggested fix:** not given by the review

  `src/fixed.ts:2`

  </details>

</details>

### What you can do

- **Fix it**, push, and run the audit again.
- **Disagree with it?** Say why to Claude, in a session on this branch. The next audit reads your prompt, though a model still decides whether your reasoning covers this finding.
- **Accept it as by design:** in a Claude Code session on this branch, send this line as its own message, with nothing else in it:

  ```
  audit-accept 123 1: <why this is by design>
  ```

Run the audit again from the checkout that holds this branch:

```
<main checkout>/.gaia/cli/gaia audit run --pr 123 --root "$PWD"
```

---

Cost and time: $6.50, 27m10s
