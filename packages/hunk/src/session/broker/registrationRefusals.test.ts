import { describe, expect, test } from "bun:test";
import {
  createTestSessionRegistration,
  createTestSessionReviewFile,
  createTestSessionSnapshot,
} from "../../../../../test/helpers/session-daemon-fixtures";
import { HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE } from "../client/daemonMessages";
import { HUNK_SESSION_REGISTRATION_LIMITS } from "./registrationAdmission";
import {
  describeRegistrationRefusal,
  HUNK_DAEMON_FULL_MESSAGE,
  MAX_REFUSED_SESSIONS,
  RegistrationRefusals,
} from "./registrationRefusals";

describe("RegistrationRefusals", () => {
  test("lists a refused window until it registers", () => {
    const refusals = new RegistrationRefusals(() => true);
    refusals.record(createTestSessionRegistration(), "Too large.");

    expect(refusals.list()).toEqual([
      {
        sessionId: "session-1",
        pid: 123,
        title: "repo working tree",
        cwd: "/repo",
        repoRoot: "/repo",
        reason: "Too large.",
      },
    ]);
    // The same window can register a different review than the one refused.
    refusals.forget(createTestSessionRegistration({ sessionId: "session-2" }));
    expect(refusals.list()).toEqual([]);
  });

  test("forgets a refused window whose process exited", () => {
    const running = new Set([1, 2]);
    const refusals = new RegistrationRefusals((pid) => running.has(pid));
    refusals.record(createTestSessionRegistration({ sessionId: "a", pid: 1 }));
    refusals.record(createTestSessionRegistration({ sessionId: "b", pid: 2 }));

    running.delete(1);
    expect(refusals.list().map((refusal) => refusal.sessionId)).toEqual(["b"]);
  });

  test("keeps only the newest refusals, and none without a readable identity", () => {
    const refusals = new RegistrationRefusals(() => true);
    for (const unreadable of [null, "text", {}, { sessionId: "a", pid: 1, cwd: "/repo" }]) {
      refusals.record(unreadable);
    }
    refusals.record(createTestSessionRegistration({ cwd: "x".repeat(5_000) }));
    expect(refusals.list()).toEqual([]);

    for (let index = 0; index <= MAX_REFUSED_SESSIONS; index += 1) {
      refusals.record(
        createTestSessionRegistration({ sessionId: `session-${index}`, pid: index + 1 }),
      );
    }
    const listed = refusals.list();
    expect(listed).toHaveLength(MAX_REFUSED_SESSIONS);
    expect(listed[0]?.sessionId).toBe("session-1");
  });
});

describe("describeRegistrationRefusal", () => {
  test("names the size of an oversized review and otherwise what the daemon could not do", () => {
    const snapshot = createTestSessionSnapshot();
    const files = Array.from({ length: HUNK_SESSION_REGISTRATION_LIMITS.maxFiles + 1 }, () =>
      createTestSessionReviewFile(),
    );

    expect(
      describeRegistrationRefusal(createTestSessionRegistration({ files }), snapshot, "invalid"),
    ).toContain("This review has 5,001 files");
    expect(
      describeRegistrationRefusal(createTestSessionRegistration(), snapshot, "capacity-exceeded"),
    ).toBe(HUNK_DAEMON_FULL_MESSAGE);
    expect(describeRegistrationRefusal({}, snapshot, "invalid")).toBe(
      HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE,
    );
  });
});
