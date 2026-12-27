import { expect, test } from "bun:test";
import { createExtensionChildEnvironment } from "./childEnvironment";

test("drops repository selection and keeps the user's own Git settings", () => {
  const env = {
    PATH: "bin",
    GIT_DIR: "/repo/.git",
    GIT_WORK_TREE: "/repo",
    GIT_INDEX_FILE: "/repo/.git/index",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.proxy",
    GIT_CONFIG_VALUE_0: "http://proxy.example",
    GIT_CONFIG_PARAMETERS: "'http.proxy'='http://proxy.example'",
    GIT_SSH_COMMAND: "ssh -i key",
  };

  expect(createExtensionChildEnvironment(env)).toEqual({
    PATH: "bin",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.proxy",
    GIT_CONFIG_VALUE_0: "http://proxy.example",
    GIT_CONFIG_PARAMETERS: "'http.proxy'='http://proxy.example'",
    GIT_SSH_COMMAND: "ssh -i key",
  });
  expect(env.GIT_DIR).toBe("/repo/.git");
});
