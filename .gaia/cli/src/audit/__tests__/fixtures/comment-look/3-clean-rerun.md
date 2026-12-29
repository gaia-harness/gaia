## 🟢 GAIA Audit: Clean

The audit fixed 1 problem. 2 residuals remain, both Minor.

<details><summary>Fixed: 1 finding</summary>

- 🔴 **Major** · [a | pipe and newline.](https://github.com/gaia-harness/gaia/blob/c3c6337b637946304aa6bafb8a0006a7b6ed9ba6/src/fixed.ts#L1)<br>New
  <details><summary>Impact and suggested fix</summary>

  **Impact:** not given by the review

  **Suggested fix:** not given by the review

  `src/fixed.ts:1`

  </details>

</details>

### Residuals (found, not fixed)

- 🔵 **Minor** · [The new exception names no line it applies to and no place its measurement is kept.](https://github.com/gaia-harness/gaia/blob/c3c6337b637946304aa6bafb8a0006a7b6ed9ba6/wiki/concepts/Coding%20Guidelines.md?plain=1#L15)<br>New · Needs a design decision
  <details><summary>Impact and suggested fix</summary>

  **Impact:** A reader cannot tell which lines the exception covers, so it cannot be applied or retired.

  **Suggested fix:** Name the lines admitted this way and where their measurement is kept.

  `wiki/concepts/Coding Guidelines.md:15`

  </details>
- 🔵 **Minor** · [The changelog entry describes how the change works, not why it matters.](https://github.com/gaia-harness/gaia/blob/c3c6337b637946304aa6bafb8a0006a7b6ed9ba6/CHANGELOG.md?plain=1#L62)<br>Carried · Would need another audit run
  <details><summary>Impact and suggested fix</summary>

  **Impact:** Someone deciding whether to upgrade has to read past the mechanics.

  **Suggested fix:** Cut it to what changed and why.

  `CHANGELOG.md:62`

  </details>

---

Cost and time: $1.90, 4m13s
