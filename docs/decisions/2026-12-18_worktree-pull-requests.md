Decision (18 Dec 2026, @joshxpierce): Installed Uuli for Mac and daily Dev can publish a chat’s committed work on its managed GitHub branch, open a pull request and track checks. An explicit request to merge when green authorizes that revision only.

For a checked-out PR, a direct request to push in Auto can update the original branch once using the signed-in GitHub CLI. Only the chat’s committed changes on top of the recorded revision qualify. Require the open PR in the same repository, a matching head, a non-default source branch, the same account and a current session. Ask for review on ambiguity. If the branch moved, offer a comparison or leave the work local. When GitHub confirms the original commit is still in its history, the user can also review a separate follow-up PR against that branch. Never infer permission to merge or retry an uncertain push.

Offer four stopping points on the approval card. Create PR opens or updates the PR and stops. Monitor checks leaves it open. Merge when green authorizes the reviewed revision and stops at merge. Monitor merge CI adds read-only monitoring of GitHub Actions push runs for the resulting commit on the destination branch. The user's choice overrides the suggestion. Record the approved scope. Use creation alone by default.

Show the repository, branch, commit, title and merge choice together. Auto can take a direct request for the same action in the reviewed session. Keep the local commit review, Mac command rules and human release boundary. Use the signed-in GitHub CLI, with no credentials in chat. Never force push, bypass protections or merge without passing checks.

Keep one watch per chat locally for up to a day, including across restarts. Stop on changed identity or revision, failed checks, a revoked grant or an uncertain outcome. Show status in the chat, sidebar and HUD. Stopping a watch leaves the branch and PR in place.

A passing workflow alone cannot confirm a deployment. For Uuli’s Mac installer, check that the draft target contains the merge commit and the expected installer assets are present. A newer build may cover cancelled runs. A failed build stays visible for review. Never publish, retry workflows, revert or merge again from the post-merge monitor.

See `apps/core/src/lib/server/live/pull-request.ts` and `pull-watch.ts`.
