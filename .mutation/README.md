# Throwaway: mutation runs for the parallel integration suite

This branch exists to run `.github/workflows/mutation-split.yml` on GitHub's runner,
the machine class CI's Tests job uses. It is never merged. Each job applies one
mutation inside its own checkout, runs it, and uploads what vitest reported. Nothing
mutated is committed. The results are recorded in
`docs/requirements/evidence/parallel-integration-suite.md` on the pull request's branch.
