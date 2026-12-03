# BuildDoctor Action

When a CI run fails on a pull request, this action reads the failed jobs' logs, asks BuildDoctor to
diagnose them, and posts one comment with copy-paste terminal fix commands. Later failures of the same
workflow update that comment instead of adding more.

Static analysis only. Nothing in your repository is executed.

## Use it

Add a workflow that runs after your CI workflow finishes:

```yaml
# .github/workflows/builddoctor.yml
name: BuildDoctor
on:
  workflow_run:
    workflows: ["CI"]        # the name of the workflow to watch
    types: [completed]

permissions:
  actions: read
  pull-requests: write

jobs:
  diagnose:
    if: github.event.workflow_run.conclusion == 'failure'
    runs-on: ubuntu-latest
    steps:
      - uses: AK-Lmn/BuildDoctor/action@main
```

## Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `github-token` | `${{ github.token }}` | Reads job logs, writes the comment. |
| `api-url` | `https://build-doctor.vercel.app` | BuildDoctor server that analyzes the log. |
| `api-token` | none | Bearer token for the server. Without it the run counts as an anonymous client with the public rate limit. Store it as a secret. |
| `allow-ai-for-private` | `false` | Let the server send a private repository's failed log to the AI model. |
| `max-log-chars` | `150000` | Log budget. The end of the log is kept. |

## What leaves your repository

The failed jobs' logs (secrets are redacted server-side, but check your own logs) go to `api-url`.
For a public repository the server also reads its public config files from GitHub. For a private
repository only the log is sent, never the repository URL.
To keep logs in-house, deploy BuildDoctor yourself and set `api-url`.

## Behavior

- Skips runs that no pull request triggered, and runs that did not fail.
- Works for pull requests from forks. GitHub leaves `pull_requests` empty for those, so the action finds the pull request by its head branch. It runs from `workflow_run`, in the base repository, and never checks out the pull request's code.
- Private repositories: the repository URL is never sent, and the log is not sent to the AI model unless you set `allow-ai-for-private: true`. You still get the deterministic diagnosis.
- Never fails your workflow: if the diagnosis cannot be produced it logs a warning and exits 0.
- Fix commands come from deterministic rules. Anything written by a model is shown separately
  and labeled "AI-suggested, not verified — check before running."

## GitHub App instead of a workflow

The BuildDoctor server also exposes `/api/github/webhook` for a GitHub App, so repositories can
get the same comment without adding a workflow. See the main README for the App settings.
