/**
 * Variables that point Git at one repository instead of the directory it runs in.
 *
 * Git exports them to hooks and shell aliases, so `hunk extension install` started from one of
 * those inherits the caller's repository. This is `git rev-parse --local-env-vars` without
 * `GIT_CONFIG_PARAMETERS` and `GIT_CONFIG_COUNT`, which carry the user's one-off settings such as
 * a proxy, a credential helper, or a URL rewrite that the clone still needs.
 */
const REPOSITORY_VARIABLES = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
];

/**
 * Build the environment for a child that acquires an extension: Git itself, or a package manager
 * that runs Git for its dependencies. The child then works only in the directory Hunk gives it.
 */
export function createExtensionChildEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment = { ...env };

  for (const name of REPOSITORY_VARIABLES) delete environment[name];

  return environment;
}
