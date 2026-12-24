# AI review

One place that decides which AIs review pull requests in this organization, and with which API keys.

## Settings

Both are in the organization settings, under **Secrets and variables → Actions**.

**The variable `AI_REVIEWERS`** has one line per AI:

```
# <provider> <auto|comment|off> <model> [private]
deepseek auto <model ID>
claude comment <model ID> private
openai comment <model ID>
```

| Word | Meaning |
|---|---|
| provider | `claude`, `openai` or `deepseek` |
| `auto` | Reviews every push to a pull request, and on request |
| `comment` | Reviews only on request: with a label or a comment |
| `off` | Never reviews |
| model | The model ID, as the API of the provider names it |
| `private` | May also see the code of private repositories. Without it, the AI is skipped there. |

**The secrets** `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `DEEPSEEK_API_KEY`. Only those of the AIs in use are needed.

The variable and the secrets must be available to each repository that uses this workflow. Private repositories can't read them on GitHub Free.

## Asking for a review

**With a label:** set `review:claude`, `review:openai` or `review:deepseek` on the pull request. Each label starts one review. A later push doesn't repeat it; to get another one, remove the label and set it again. On a draft, the label takes effect when the pull request is marked as ready.

**With a comment**, which needs write access to the repository:

- `/review`: every AI that is not `off`
- `/review claude`: only that one; several names work too

The review of an `auto` AI ends with a line that tells how to ask the `comment` AIs.

## When a review runs

- Only on open pull requests that are ready for review. A draft is never reviewed, not even with a label or `/review`. Marking it as ready starts the `auto` reviews.
- While a pull request has a merge conflict, GitHub starts no workflow for a push or a label. Resolve the conflict first, or comment `/review`. A label set during the conflict starts nothing afterwards either: remove it and set it again.
- Pull requests from bots are not reviewed by themselves, only on request.
- Pull requests from forks are only reviewed with `/review`: GitHub gives their other events no access to the keys.
- Each AI has one comment on the pull request and updates it.
- A review is advice. A used-up quota, a wrong key or an outage at the provider gives a warning in the comment and in the run, and the check stays green. The last review stays in the comment.

## Adding a repository

Add `.github/workflows/ai-review.yml`:

```yaml
name: AI review

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, labeled]
  issue_comment:
    types: [created]

permissions: {}

jobs:
  ai:
    if: >-
      (github.event_name == 'pull_request'
        && (github.event.action != 'labeled' || startsWith(github.event.label.name, 'review:')))
      || (github.event.issue.pull_request && startsWith(github.event.comment.body, '/review'))
    permissions:
      contents: read
      pull-requests: write
    uses: taikoxyz/pr-ai-review/.github/workflows/review.yml@main
    with:
      reviewers: ${{ vars.AI_REVIEWERS }}
    secrets:
      ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
      OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
      DEEPSEEK_API_KEY: ${{ secrets.DEEPSEEK_API_KEY }}
```

Create the labels `review:claude` and `review:openai` in the repository, and `review:deepseek` if you want to repeat its reviews with a label.

`/review` works once the file is on the default branch. The labels work before that, on the pull request that adds the file.

What the AIs should know about the repository goes into `.github/ai-review.md`. It is read from the base branch, so a pull request can't change the rules it is reviewed by.

## Security

- The code of a pull request is never checked out or run. The AIs get the diff and the changed files as text, and have no tools.
- Each job sees only the key of its own AI, and a token that can read the repository and comment.
- The other repositories run what is on `main` here, next to their API keys. Keep `main` protected: changes only through a reviewed pull request.
- This repository has to be public, because a public repository can't call a workflow in a private one.

## Development

Plain Node.js without packages. Run the tests with `node --test`.

`icons/` holds the pictures in the titles of the comments, one `<provider>.png` for each AI. The logos come from [lobehub/lobe-icons](https://github.com/lobehub/lobe-icons) (MIT) and belong to their companies. Don't move or rename the files: comments that are already posted load them from `main`.
