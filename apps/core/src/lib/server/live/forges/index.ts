import { detect, kindOf, projectURL } from '../../../chats/forge.ts';
import * as gh from '../github.ts';
import { gitHub } from './github.ts';
import { gitLab } from './gitlab.ts';
import { azure } from './azure-devops.ts';
import type { ForgeAdapter } from './types.ts';
export function forge(repo: string): ForgeAdapter {
  if (!repo || detect(projectURL(repo)) !== repo) throw Error('Unsupported repository');
  const kind = kindOf(repo);
  return {
    kind,
    detect: (url) => detect(url) === repo,
    ...{ github: gitHub, gitlab: gitLab, ado: azure }[kind](repo),
    updateReview: (common, sha, branch, expected) => gh.push(common, repo, sha, branch, expected)
  };
}
