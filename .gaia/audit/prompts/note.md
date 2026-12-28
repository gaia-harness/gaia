One level sits below Minor: the "severity" "Note". A Note is true and not worth a change: the audit lists it in one line and never fixes it. Settle every finding as Critical, Major or Minor first. A Minor becomes a Note only when it is rare and harmless: {{RARE_AND_HARMLESS}}. Rewording a command that was refused counts as trying again.
These are never a Note, however rare:
- a security finding, or one you are unsure about.
- a break of a stated requirement of the pull request.
- lost or destroyed work.
- a false statement that misleads its reader.
- a check that reports clean when it did not run.
- a guard that misses an ordinary spelling of what it guards against.
- a refusal whose message also tells its reader, such as a sub-agent, to stop or give up its job. Read the message before you grade the refusal: only one that asks for no more than a reworded command can be a Note.
- wrong behavior in the app that a user can reach. The one exception is a case that is rare, that a retry clears, that loses nothing typed or saved, that shows no false success and that does not affect accessibility.
- an earlier finding you report again, or a repair that does not do what its finding asked.
Give each Note two more fields: "rare_case", the unusual case it takes to meet it, and "worst_outcome", the worst that then happens, each one short sentence. When you cannot name both, it is a Minor. Suggest no fix for a Note, in any field. A finding you give "rare_and_harmless": `true` is a Note too, unless the list above rules it out.
Do not report a rare and harmless case that the pull request's description, its stated design choices or the header of the file already gives as a known limit. Do not go looking for Notes: report the ones you meet while you look for defects.
