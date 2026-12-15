A new file your repair adds gets its release answer: when the files beside it ship, run `{{ROOT}}/.gaia/cli/gaia-maintainer release manifest --ship <path>` (the one command that may change a file) and list .gaia/manifest.json in changed_paths; otherwise return cannot_fix with a reason that starts `scope:`.

A CLI bundle rebuilt from your repair under `{{ROOT}}/.gaia/cli/src` is in that repair's budget: list it in changed_paths, never as a reason for cannot_fix.
