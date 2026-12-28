## 🔴 GAIA Audit: Parked

1 Major problem blocks the merge. The audit fixed 2 problems and could not fix this one. The session that ran the audit asks what to do next.

### Blocking the merge

- 🔴 **Major** · [When the limit on paths cannot be read, every neighbouring file is skipped without a warning.](https://github.com/gaia-harness/gaia/blob/c3c6337b637946304aa6bafb8a0006a7b6ed9ba6/.gaia/cli/src/audit/neighbours.ts#L135)<br>The fix needs more files than the audit may change
  <details><summary>Impact and suggested fix</summary>

  **Impact:** The fix misses files that name the same thing, and nobody is told.

  **Suggested fix:** Report the unreadable limit and keep the neighbours.

  `.gaia/cli/src/audit/neighbours.ts:135`

  </details>

### Also unfixed

- 🔵 **Minor** · [The new exception names no line it applies to and no place its measurement is kept.](https://github.com/gaia-harness/gaia/blob/c3c6337b637946304aa6bafb8a0006a7b6ed9ba6/wiki/concepts/Coding%20Guidelines.md?plain=1#L15)<br>Would need another audit run
  <details><summary>Impact and suggested fix</summary>

  **Impact:** A reader cannot tell which lines the exception covers, so it cannot be applied or retired.

  **Suggested fix:** Name the lines admitted this way and where their measurement is kept.

  `wiki/concepts/Coding Guidelines.md:15`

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

---

Cost and time: $6.50, 27m10s
